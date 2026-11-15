using System;
using System.IO;
using System.Linq;
using System.Security.Cryptography;
using System.Text;
using Newtonsoft.Json;
using Newtonsoft.Json.Linq;

namespace Example.AssetExplorer
{
    // Single-writer store. Publication is a same-directory atomic rename/replace;
    // never delete the old store as a fallback when atomic replacement is unsupported.
    public sealed class ImportRecordStore
    {
        private readonly string path;
        private readonly Action<string> beforePublish;
        private readonly Action<FileStream, byte[]> writeTemporary;

        public ImportRecordStore(string path, Action<string> beforePublish = null, Action<FileStream, byte[]> writeTemporary = null)
        {
            this.path = Path.GetFullPath(path);
            this.beforePublish = beforePublish;
            this.writeTemporary = writeTemporary;
        }

        public void Preflight() { Read(out _); }

        private JArray Read(out byte[] original)
        {
            BundleStager.CheckRoute(path);
            original = File.Exists(path) ? File.ReadAllBytes(path) : null;
            if (original == null) return new JArray();
            try
            {
                using (var input = new MemoryStream(original))
                using (var reader = new StreamReader(input, new UTF8Encoding(false, true), true))
                {
                    var token = JToken.Parse(reader.ReadToEnd(), new JsonLoadSettings { DuplicatePropertyNameHandling = DuplicatePropertyNameHandling.Error });
                    if (!(token is JArray array) || array.Any(record => !(record is JObject))) throw new InvalidDataException("Provenance must be an array of record objects.");
                    return array;
                }
            }
            catch (Exception error) when (error is JsonException || error is DecoderFallbackException)
            { throw new InvalidDataException("Existing provenance is corrupt; it was not replaced.", error); }
        }

        public void Append(ImportRecord record)
        {
            if (record == null) throw new ArgumentNullException(nameof(record));
            var records = Read(out var original);
            records.Add(JObject.FromObject(record));
            byte[] bytes = new UTF8Encoding(false).GetBytes(records.ToString(Formatting.Indented));
            string directory = Path.GetDirectoryName(path);
            BundleStager.CheckRoute(directory);
            Directory.CreateDirectory(directory);
            string temporary = Path.Combine(directory, ".imports-" + Guid.NewGuid().ToString("N") + ".tmp");
            string receipt = null;
            bool owned = false;
            try
            {
                using (var output = new FileStream(temporary, FileMode.CreateNew, FileAccess.ReadWrite, FileShare.None))
                {
                    owned = true;
                    try
                    {
                        if (writeTemporary == null) output.Write(bytes, 0, bytes.Length);
                        else writeTemporary(output, bytes);
                        output.Flush(true);
                    }
                    finally
                    {
                        output.Flush();
                        output.Position = 0;
                        using (var hash = SHA256.Create()) receipt = BitConverter.ToString(hash.ComputeHash(output)).Replace("-", "").ToLowerInvariant();
                    }
                }
                beforePublish?.Invoke(temporary);
                BundleStager.CheckRoute(path);
                BundleStager.CheckRoute(temporary);
                byte[] current = File.Exists(path) ? File.ReadAllBytes(path) : null;
                if ((original == null) != (current == null) || (original != null && !original.SequenceEqual(current))) throw new IOException("Provenance changed during publication; no record was appended.");
                if (BundleStager.Hash(temporary, false, System.Threading.CancellationToken.None) != receipt) throw new IOException("Temporary provenance changed before publication.");
                if (original == null) File.Move(temporary, path);
                else File.Replace(temporary, path, null);
            }
            catch (Exception failure)
            {
                try
                {
                    BundleStager.CheckRoute(temporary);
                    if (File.Exists(temporary))
                    {
                        if (!owned || receipt == null || BundleStager.Hash(temporary, false, System.Threading.CancellationToken.None) != receipt) throw new IOException("Refused cleanup of changed temporary provenance: " + temporary);
                        File.Delete(temporary);
                    }
                }
                catch (Exception cleanup) { throw new IOException("Provenance publication failed; temporary residual: " + temporary, new AggregateException(failure, cleanup)); }
                throw;
            }
        }
    }
}
