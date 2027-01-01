namespace Terraria.IO
{
    public sealed class WorldFileData(params string[] codes)
    {
        public Guid UniqueId = Guid.NewGuid();
        public int Reads;
        public List<string> GetSecretSeedCodes() { Reads++; return codes.ToList(); }
    }
}

namespace Terraria
{
    public static partial class Main
    {
        public static IO.WorldFileData ActiveWorldFileData = new("ordinary");
        public static bool gameMenu, remixWorld, tenthAnniversaryWorld, notTheBeesWorld, drunkWorld,
            skyblockWorld, dontStarveWorld, getGoodWorld, infectedSeed;
    }

    public static class WorldGen
    {
        public static bool isGeneratingOrLoadingWorld, crimson;
        public sealed class SecretSeed(string key)
        {
            public static readonly SecretSeed portalGunInChests = new("portal"),
                rainbowStuff = new("rainbow"), hallowOnTheSurface = new("hallow"), startInHardmode = new("hardstart"),
                errorWorld = new("i am error");
            public bool Check(string value) => key == value;
        }
    }
}
