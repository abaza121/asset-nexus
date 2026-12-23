using System;
using System.IO;
using System.Net;
using System.Net.Http;
using System.Threading;
using System.Threading.Tasks;

namespace Example.AssetExplorer
{
    // HTTP I/O only. Does not call Unity APIs and is safe to await off the Editor thread.
    internal static class CatalogClient
    {
        private static readonly HttpClient Client = BuildClient();
        private const int ManifestLimit = 5 * 1024 * 1024;
        public const long MaxDownloadBytes = 150L * 1024 * 1024;

        private static HttpClient BuildClient()
        {
            var handler = new HttpClientHandler { AllowAutoRedirect = false, AutomaticDecompression = DecompressionMethods.GZip | DecompressionMethods.Deflate };
            var client = new HttpClient(handler) { Timeout = TimeSpan.FromSeconds(50) };
            client.DefaultRequestHeaders.UserAgent.ParseAdd("ExampleUnityAssetExplorer/0.1 (+asset catalog browser)");
            return client;
        }

        public static void ValidateUrl(string url)
        {
            if (!Uri.TryCreate(url, UriKind.Absolute, out var parsed))
                throw new InvalidOperationException("Invalid provider URL.");
            if (parsed.Scheme != Uri.UriSchemeHttps && !(parsed.Scheme == Uri.UriSchemeHttp && parsed.IsLoopback))
                throw new InvalidOperationException("Provider URLs must use HTTPS (HTTP is allowed only for loopback development).");
            if (!string.IsNullOrEmpty(parsed.UserInfo))
                throw new InvalidOperationException("Embedded URL credentials are not allowed.");
        }

        public static async Task<string> GetJsonAsync(string url, CancellationToken ct)
        {
            ValidateUrl(url);
            try
            {
                using (var response = await Client.GetAsync(url, HttpCompletionOption.ResponseHeadersRead, ct).ConfigureAwait(false))
                {
                    response.EnsureSuccessStatusCode();
                    if (response.Content.Headers.ContentLength > ManifestLimit)
                        throw new InvalidOperationException("Catalog response too large.");
                    using (var input = await response.Content.ReadAsStreamAsync().ConfigureAwait(false))
                    using (var output = new MemoryStream())
                    {
                        await CopyLimited(input, output, ManifestLimit, ct).ConfigureAwait(false);
                        return System.Text.Encoding.UTF8.GetString(output.ToArray());
                    }
                }
            }
            catch (Exception error) when (ct.IsCancellationRequested && !(error is OperationCanceledException))
            { throw new OperationCanceledException("Catalog request canceled.", error, ct); }
        }

        public static async Task<byte[]> GetThumbnailAsync(string url, CancellationToken ct)
        {
            ValidateUrl(url);
            using (var response = await Client.GetAsync(url, HttpCompletionOption.ResponseHeadersRead, ct).ConfigureAwait(false))
            {
                response.EnsureSuccessStatusCode();
                using (var input = await response.Content.ReadAsStreamAsync().ConfigureAwait(false))
                using (var output = new MemoryStream())
                {
                    await CopyLimited(input, output, 2 * 1024 * 1024, ct).ConfigureAwait(false);
                    return output.ToArray();
                }
            }
        }

        public static async Task DownloadAsync(string url, string file, CancellationToken ct)
        {
            await DownloadAsync(url, file, MaxDownloadBytes, ct).ConfigureAwait(false);
        }

        internal static async Task DownloadAsync(string url, string file, long remainingBytes, CancellationToken ct, Action<FileStream> snapshotReceipt = null, Action<long> transferred = null)
        {
            ValidateUrl(url);
            long limit = Math.Min(MaxDownloadBytes, remainingBytes);
            if (limit < 0) throw new InvalidOperationException("Bundle byte limit exceeded.");
            try
            {
                using (var response = await Client.GetAsync(url, HttpCompletionOption.ResponseHeadersRead, ct).ConfigureAwait(false))
                {
                    response.EnsureSuccessStatusCode();
                    if (response.Content.Headers.ContentLength > limit)
                        throw new InvalidOperationException("Download exceeds the remaining transfer byte limit.");
                    using (var input = await response.Content.ReadAsStreamAsync().ConfigureAwait(false))
                    using (var output = new FileStream(file, FileMode.CreateNew, FileAccess.ReadWrite, FileShare.None))
                    {
                        try
                        {
                            await CopyLimited(input, output, limit, ct, transferred).ConfigureAwait(false);
                            if (response.Content.Headers.ContentLength.HasValue && output.Length != response.Content.Headers.ContentLength.Value)
                                throw new InvalidDataException("Download ended before the declared Content-Length.");
                        }
                        finally { snapshotReceipt?.Invoke(output); }
                    }
                }
            }
            catch (Exception error) when (ct.IsCancellationRequested)
            { throw new OperationCanceledException("Download canceled.", error, ct); }
        }

        private static async Task CopyLimited(Stream input, Stream output, long limit, CancellationToken ct, Action<long> transferred = null)
        {
            var buf = new byte[64 * 1024];
            long total = 0;
            while (true)
            {
                int count = await input.ReadAsync(buf, 0, buf.Length, ct).ConfigureAwait(false);
                if (count == 0) return;
                total += count;
                if (total > limit) throw new InvalidOperationException("Transfer exceeded configured size limit.");
                await output.WriteAsync(buf, 0, count, ct).ConfigureAwait(false);
                transferred?.Invoke(total);
            }
        }
    }
}
