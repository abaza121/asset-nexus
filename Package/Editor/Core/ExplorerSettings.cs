using UnityEditor;
using UnityEngine;

namespace Example.AssetExplorer
{
    [FilePath("ProjectSettings/AssetExplorerSettings.asset", FilePathAttribute.Location.ProjectFolder)]
    public sealed class ExplorerSettings : ScriptableSingleton<ExplorerSettings>
    {
        public string LocalFolder = "";
        public string HostedManifestUrl = "";
        public bool AllowRemoteImports;

        public string EffectiveLocalFolder =>
            string.IsNullOrWhiteSpace(LocalFolder) ? Application.dataPath : LocalFolder;

        public void Persist() => Save(true);
    }
}
