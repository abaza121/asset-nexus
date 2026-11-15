using System;
using System.Collections.Concurrent;
using System.IO;
using System.Net;
using System.Net.Sockets;
using System.Text;
using System.Threading;
using System.Threading.Tasks;

namespace Example.AssetExplorer.Tests
{
    internal sealed class LoopbackCatalogFixture : IDisposable
    {
        private readonly TcpListener listener = new TcpListener(IPAddress.Loopback, 0);
        private readonly ConcurrentDictionary<string, Func<NetworkStream, Task>> responses = new ConcurrentDictionary<string, Func<NetworkStream, Task>>();
        private readonly CancellationTokenSource stop = new CancellationTokenSource();
        private TcpClient activeClient;
        public readonly TaskCompletionSource<bool> BodyStarted = new TaskCompletionSource<bool>(TaskCreationOptions.RunContinuationsAsynchronously);
        public readonly TaskCompletionSource<bool> RequestReceived = new TaskCompletionSource<bool>(TaskCreationOptions.RunContinuationsAsynchronously);
        public TaskCompletionSource<bool> ResponseGate;
        private readonly Task worker;
        private volatile bool stopped;
        public readonly ConcurrentQueue<string> Requests = new ConcurrentQueue<string>();
        public string Url { get; }

        public LoopbackCatalogFixture()
        {
            listener.Start();
            Url = "http://127.0.0.1:" + ((IPEndPoint)listener.LocalEndpoint).Port;
            worker = Task.Run(ServeAsync);
        }

        public void Add(string path, string body) { Raw(path, "HTTP/1.1 200 OK\r\nConnection: close\r\nContent-Length: " + Encoding.UTF8.GetByteCount(body) + "\r\n\r\n" + body); }
        public void AddBytes(string path, byte[] body)
        {
            responses[path] = async stream =>
            {
                await Send(stream, "HTTP/1.1 200 OK\r\nConnection: close\r\nContent-Length: " + body.Length + "\r\n\r\n").ConfigureAwait(false);
                await stream.WriteAsync(body, 0, body.Length).ConfigureAwait(false);
            };
        }
        public void Redirect(string path, string destination) { Raw(path, "HTTP/1.1 302 Found\r\nConnection: close\r\nContent-Length: 0\r\nLocation: " + destination + "\r\n\r\n"); }
        private static Task Send(NetworkStream stream, string text)
        {
            byte[] bytes = Encoding.UTF8.GetBytes(text);
            return stream.WriteAsync(bytes, 0, bytes.Length);
        }
        private void Raw(string path, string response) { responses[path] = stream => Send(stream, response); }

        public void Stream(string path, long actualBytes, long? declaredBytes = null, bool chunked = false, int delayMs = 0)
        {
            responses[path] = async stream =>
            {
                string framing = chunked ? "Transfer-Encoding: chunked\r\n" : declaredBytes.HasValue ? "Content-Length: " + declaredBytes.Value + "\r\n" : "";
                await Send(stream, "HTTP/1.1 200 OK\r\nConnection: close\r\n" + framing + "\r\n").ConfigureAwait(false);
                var buffer = new byte[65536];
                for (long sent = 0; sent < actualBytes;)
                {
                    int count = (int)Math.Min(buffer.Length, actualBytes - sent);
                    if (chunked) await Send(stream, count.ToString("x") + "\r\n").ConfigureAwait(false);
                    await stream.WriteAsync(buffer, 0, count, stop.Token).ConfigureAwait(false);
                    if (chunked) await Send(stream, "\r\n").ConfigureAwait(false);
                    sent += count;
                    BodyStarted.TrySetResult(true);
                    if (delayMs > 0) await Task.Delay(delayMs, stop.Token).ConfigureAwait(false);
                }
                if (chunked) await Send(stream, "0\r\n\r\n").ConfigureAwait(false);
            };
        }

        private async Task ServeAsync()
        {
            while (!stopped)
            {
                try
                {
                    using (var client = await listener.AcceptTcpClientAsync().ConfigureAwait(false))
                    using (var stream = client.GetStream())
                    using (var reader = new StreamReader(stream, Encoding.ASCII, false, 1024, true))
                    {
                        activeClient = client;
                        string request = await reader.ReadLineAsync().ConfigureAwait(false);
                        string path = request.Split(' ')[1];
                        while (!string.IsNullOrEmpty(await reader.ReadLineAsync().ConfigureAwait(false))) { }
                        Requests.Enqueue(path);
                        RequestReceived.TrySetResult(true);
                        if (ResponseGate != null) await ResponseGate.Task.ConfigureAwait(false);
                        if (responses.TryGetValue(path, out var configured)) await configured(stream).ConfigureAwait(false);
                        else await Send(stream, "HTTP/1.1 404 Not Found\r\nConnection: close\r\nContent-Length: 0\r\n\r\n").ConfigureAwait(false);
                    }
                }
                catch (Exception) when (stopped) { return; }
                catch (IOException) { /* A client may reject a capped transfer or cancel it. */ }
                catch (SocketException) { /* Same expected disconnected-client case. */ }
                finally { activeClient = null; }
            }
        }

        public void Dispose()
        {
            stopped = true;
            stop.Cancel();
            ResponseGate?.TrySetResult(true);
            listener.Stop();
            activeClient?.Dispose();
            if (!worker.Wait(5000)) throw new IOException("Loopback fixture did not stop.");
            stop.Dispose();
        }
    }
}
