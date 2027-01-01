using System.Reflection;

// 与既有发行包一致：热接入组件固定 1.0.0.0，版本信息不参与任何身份校验
// （发行校验只用 manifest.json 里的文件 SHA-256 与接收端的 MVID）。
[assembly: AssemblyCompany("TsWeb.LocalHotload.Bootstrap")]
[assembly: AssemblyConfiguration("Release")]
[assembly: AssemblyFileVersion("1.0.0.0")]
[assembly: AssemblyInformationalVersion("1.0.0")]
[assembly: AssemblyProduct("TsWeb.LocalHotload.Bootstrap")]
[assembly: AssemblyTitle("TsWeb.LocalHotload.Bootstrap")]
[assembly: AssemblyVersion("1.0.0.0")]
