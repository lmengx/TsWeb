namespace LazyAPI.ConfigFiles;

public abstract class JsonConfigBase<T> where T : JsonConfigBase<T>, new()
{
    private static T? _instance;
    private string path = "";
    private string FullFilename => path;
    public static void Seed(T value, string filename) { value.path = filename; _instance = value; }
    public static T Instance => throw new Exception("discovery must not initialize a config singleton");
}
