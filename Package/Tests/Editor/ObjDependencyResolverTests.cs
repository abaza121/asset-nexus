using System;
using System.IO;
using System.Diagnostics;
using System.Threading;
using System.Threading.Tasks;
using NUnit.Framework;

namespace Example.AssetExplorer.Tests
{
    public sealed class ObjDependencyResolverTests
    {
        private string root;
        [SetUp] public void SetUp() { root = Path.Combine(Path.GetTempPath(), "NexusObj_" + Guid.NewGuid().ToString("N")); Directory.CreateDirectory(root); }
        [TearDown] public void TearDown() { if (Directory.Exists(root)) Directory.Delete(root, true); }
        private string Write(string path, string text) { string full = Path.Combine(root, path); Directory.CreateDirectory(Path.GetDirectoryName(full)); File.WriteAllText(full, text); return full; }

        [Test]
        public async Task FollowsOnlyExplicitLibrariesAndSharedTextures()
        {
            var obj = Write("model.obj", "mtllib \"materials/first one.mtl\" materials/second.mtl # note\n");
            Write("materials/first one.mtl", "newmtl first\nmap_Kd -s 1 1 1 ../textures/color.png\n");
            Write("materials/second.mtl", "newmtl second\nmap_Ka ../textures/color.png\n");
            Write("textures/color.png", "fixture bytes");
            Write("unrelated.exe", "never include");
            var plan = await ObjDependencyResolver.ResolveAsync(obj, CancellationToken.None);
            Assert.That(plan.Files.Count, Is.EqualTo(4));
            Assert.That(plan.Files[0].RelativePath, Is.EqualTo("model.obj"));
            Assert.That(plan.Files[3].RelativePath, Is.EqualTo("materials/second.mtl"));
        }

        [TestCase("../outside.mtl")]
        [TestCase("C:drive.mtl")]
        [TestCase("https://example.com/file.mtl")]
        public void UnsafeReferencesFail(string reference)
        {
            var obj = Write("model.obj", "mtllib " + reference + "\n");
            Assert.ThrowsAsync<ArgumentException>(async () => await ObjDependencyResolver.ResolveAsync(obj, CancellationToken.None).ConfigureAwait(false));
        }

        [Test]
        public void MissingRequiredTextureFails()
        {
            var obj = Write("model.obj", "mtllib material.mtl\n");
            Write("material.mtl", "map_Kd missing.png\n");
            Assert.ThrowsAsync<FileNotFoundException>(async () => await ObjDependencyResolver.ResolveAsync(obj, CancellationToken.None).ConfigureAwait(false));
        }

        [Test]
        public async Task GeometryOnlyObjHasOneFile()
        {
            var obj = Write("model.obj", "v 0 0 0\n");
            Assert.That((await ObjDependencyResolver.ResolveAsync(obj, CancellationToken.None)).Files.Count, Is.EqualTo(1));
        }

        [Test]
        public void CancellationAndLineLimitsAreEnforced()
        {
            var obj = Write("model.obj", new string('x', 65537));
            Assert.ThrowsAsync<ArgumentException>(async () => await ObjDependencyResolver.ResolveAsync(obj, CancellationToken.None).ConfigureAwait(false));
            Assert.CatchAsync<OperationCanceledException>(async () => await ObjDependencyResolver.ResolveAsync(obj, new CancellationToken(true)).ConfigureAwait(false));
        }

        [TestCase("map_Ka")][TestCase("map_Kd")][TestCase("map_Ks")][TestCase("map_Ke")]
        [TestCase("map_Ns")][TestCase("map_d")][TestCase("bump")][TestCase("map_Bump")]
        [TestCase("norm")][TestCase("disp")][TestCase("decal")][TestCase("refl")]
        public async Task TextureDirectivesAndQuotedWindowsPathsAreResolved(string directive)
        {
            var obj = Write("model.obj", "mtllib materials/material.mtl\n");
            Write("materials/material.mtl", directive + " \"..\\textures\\color map.png\" # comment\n");
            Write("textures/color map.png", "fixture");
            Assert.That((await ObjDependencyResolver.ResolveAsync(obj, CancellationToken.None)).Files.Count, Is.EqualTo(3));
        }

        [TestCase("-blendu on")][TestCase("-blendv off")][TestCase("-cc on")][TestCase("-clamp off")]
        [TestCase("-imfchan r")][TestCase("-type sphere")][TestCase("-bm 1")][TestCase("-boost 2")]
        [TestCase("-texres 512")][TestCase("-mm 0 1")][TestCase("-o -1 0 1")][TestCase("-s 1 1")][TestCase("-t 0")]
        public async Task StandardTextureOptionsPreserveTheFilename(string options)
        {
            var obj = Write("model.obj", "mtllib material.mtl\n");
            Write("material.mtl", "map_Kd " + options + " texture.png\n");
            Write("texture.png", "fixture");
            Assert.That((await ObjDependencyResolver.ResolveAsync(obj, CancellationToken.None)).Files.Count, Is.EqualTo(3));
        }

        [TestCase("-unknown 1 texture.png")][TestCase("-mm 1 texture.png")]
        [TestCase("texture.png extra.png")][TestCase("-bm nope texture.png")]
        [TestCase("-s NaN texture.png")][TestCase("-o Infinity texture.png")]
        public void AmbiguousOrMalformedTextureOptionsFail(string reference)
        {
            var obj = Write("model.obj", "mtllib material.mtl\n");
            Write("material.mtl", "map_Kd " + reference + "\n");
            Write("texture.png", "fixture");
            Assert.ThrowsAsync<ArgumentException>(async () => await ObjDependencyResolver.ResolveAsync(obj, CancellationToken.None).ConfigureAwait(false));
        }

        [Test]
        public async Task ExactAsciiLineLimitAcceptsCrLf()
        {
            var obj = Write("model.obj", "#" + new string('x', 65535) + "\r\n");
            Assert.That((await ObjDependencyResolver.ResolveAsync(obj, CancellationToken.None)).Files.Count, Is.EqualTo(1));
        }

        [Test]
        public void MultibyteLinesAreLimitedByBytes()
        {
            var obj = Write("model.obj", "#" + new string('\u00e9', 32768));
            Assert.ThrowsAsync<ArgumentException>(async () => await ObjDependencyResolver.ResolveAsync(obj, CancellationToken.None).ConfigureAwait(false));
        }

        [Test]
        public void OversizedMtlFails()
        {
            var obj = Write("model.obj", "mtllib material.mtl\n");
            Write("material.mtl", new string(' ', 2 * 1024 * 1024 + 1));
            Assert.ThrowsAsync<ArgumentException>(async () => await ObjDependencyResolver.ResolveAsync(obj, CancellationToken.None).ConfigureAwait(false));
        }

        [Test]
        public void JunctionRoutesAreRejectedBeforeReadingReferences()
        {
            var obj = Write("model.obj", "mtllib linked/material.mtl\n");
            Write("real/material.mtl", "newmtl safe\n");
            string link = Path.Combine(root, "linked");
            var start = new ProcessStartInfo("powershell.exe")
            {
                Arguments = "-NoProfile -NonInteractive -Command \"New-Item -ItemType Junction -Path '" + link.Replace("'", "''") + "' -Target '" + Path.Combine(root, "real").Replace("'", "''") + "' | Out-Null\"",
                UseShellExecute = false,
                CreateNoWindow = true
            };
            try
            {
                using (var process = Process.Start(start))
                {
                    Assert.That(process.WaitForExit(10000), Is.True, "Junction creation timed out.");
                    Assert.That(process.ExitCode, Is.Zero, "A capable Windows reparse-point run is required.");
                }
                Assert.That(File.GetAttributes(link) & FileAttributes.ReparsePoint, Is.Not.Zero);
                Assert.ThrowsAsync<ArgumentException>(async () => await ObjDependencyResolver.ResolveAsync(obj, CancellationToken.None).ConfigureAwait(false));
                Assert.That(File.Exists(Path.Combine(root, "real/material.mtl")), Is.True);
            }
            finally
            {
                if (Directory.Exists(link) && (File.GetAttributes(link) & FileAttributes.ReparsePoint) != 0) Directory.Delete(link);
            }
        }

        [Test]
        public async Task ExactMaterialByteLimitIsAccepted()
        {
            var obj = Write("model.obj", "mtllib material.mtl\n");
            string line = "#" + new string('x', 32766) + "\n";
            using (var writer = new StreamWriter(Path.Combine(root, "material.mtl"), false, new System.Text.UTF8Encoding(false)))
                for (int i = 0; i < 64; i++) writer.Write(line);
            Assert.That(new FileInfo(Path.Combine(root, "material.mtl")).Length, Is.EqualTo(2 * 1024 * 1024));
            Assert.That((await ObjDependencyResolver.ResolveAsync(obj, CancellationToken.None)).Files.Count, Is.EqualTo(2));
        }

        [Test]
        public void ExcessiveReferencedFileCountFails()
        {
            var references = new System.Text.StringBuilder("mtllib");
            for (int i = 0; i < 64; i++)
            {
                string name = "m" + i + ".mtl";
                Write(name, "newmtl basic\n");
                references.Append(" ").Append(name);
            }
            var obj = Write("model.obj", references.ToString());
            Assert.ThrowsAsync<ArgumentException>(async () => await ObjDependencyResolver.ResolveAsync(obj, CancellationToken.None).ConfigureAwait(false));
        }

        [Test]
        public void CancellationInterruptsLargeParseWork()
        {
            var obj = Path.Combine(root, "model.obj");
            using (var writer = new StreamWriter(obj))
                for (int i = 0; i < 4096; i++) writer.WriteLine("#" + new string('x', 2047));
            using (var cancellation = new CancellationTokenSource())
            {
                cancellation.CancelAfter(5);
                Assert.CatchAsync<OperationCanceledException>(async () => await ObjDependencyResolver.ResolveAsync(obj, cancellation.Token).ConfigureAwait(false));
            }
        }
    }
}
