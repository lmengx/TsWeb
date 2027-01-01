// TsWeb.LocalHotload.Native - first-load injection bridge for Windows x64.
//
// This file is an adaptation of the original prototype source, kept at
//   <workspace>/research/tshock-firstload-20261026/native/firstload.cpp
// The only changes are the renamed managed type (TsWeb.FirstLoad.* ->
// TsWeb.LocalHotload.*), local type declarations instead of the prototype's vendored
// framework headers, and comments. Logic, error codes, HRESULT passthrough and the
// absence of any native exception guard are the prototype's, not an invention.
//
// Exported entry (called by TsWeb.LocalHotload.Injector through CreateRemoteThread):
//   DWORD FirstLoadBootstrap(void* argument)
//     argument = L"<absolute path to TsWeb.LocalHotload.Bootstrap.dll>\n<absolute path to request json>"
//     returns  = thread exit code; 0 means the managed side took over, otherwise a failure code
//
// Call chain:
//   1) Direct CoreCLR route (what the export always uses): GetModuleHandleW("coreclr.dll")
//      + GetProcAddress("GetCLRRuntimeHost") -> GetCLRRuntimeHost(IID_ICLRRuntimeHost2)
//      -> ICLRRuntimeHost2::CreateDelegate(1, "System.Private.CoreLib",
//         "Internal.Runtime.InteropServices.ComponentActivator",
//         "LoadAssemblyAndGetFunctionPointer", &pointer) -> runtime->Release().
//      The already running host is used; no CLR Start/Stop and no second runtime.
//   2) Fallback route (directCoreClr == false): hostfxr_get_runtime_delegate(nullptr,
//      hdt_load_assembly_and_get_function_pointer, ...).
//   3) The resolved loader resolves TsWeb.LocalHotload.Bootstrap.Entry.Enter and is
//      invoked with the request path and (wcslen + 1) * sizeof(wchar_t) bytes.
//
// ComponentActivator decodes its string arguments with Marshal.PtrToStringAuto, which is
// UTF-16 on Windows, so every string passed here is wide. It also requires
// reserved == nullptr and a non-null functionHandle.
//
// Failure codes (0xE0xx), identical to the prototype:
//   0xE001 missing argument
//   0xE002 argument has no '\n' separator
//   0xE003 hostfxr.dll is not loaded in the target process
//   0xE004 hostfxr.dll has no hostfxr_get_runtime_delegate
//   0xE005 the loader was not returned (or the hostfxr status is passed through)
//   0xE006 Bootstrap.Entry.Enter could not be resolved (or the loader status is passed through)
//   0xE010 coreclr.dll is not loaded in the target process
//   0xE011 coreclr.dll has no GetCLRRuntimeHost
//   0xE012 GetCLRRuntimeHost failed (or its HRESULT is passed through)
// When a status is non-zero it is returned as-is instead of the generic code, exactly as
// the prototype does, so panel diagnostics keep the real HRESULT.
//
// The shipped binary also contains a non-exported block at RVA 0x15B0 that is not reachable
// from the single exported entry point and has no counterpart in the prototype, so it is not
// reproduced here. Parts of this comment block were written in Chinese in the repository
// history; the file itself must stay ASCII-only because the release build compiles it with
// "cl /nologo /LD /MT /EHsc /W4 /std:c++17" and no /utf-8 switch.

#define WIN32_LEAN_AND_MEAN
#include <windows.h>

#include <cstdint>
#include <string>

namespace {

// IID_ICLRRuntimeHost2 (matches __uuidof(ICLRRuntimeHost2) used by the prototype).
constexpr GUID kIidICLRRuntimeHost2 = {
    0x712ab73fu, 0x2c22u, 0x4807u, {0xadu, 0x7eu, 0xf5u, 0x01u, 0xd7u, 0xb7u, 0x2cu, 0x2du}};

constexpr wchar_t kCoreClrModule[] = L"coreclr.dll";
constexpr wchar_t kHostFxrModule[] = L"hostfxr.dll";
constexpr char kGetClrRuntimeHostExport[] = "GetCLRRuntimeHost";
constexpr char kHostFxrGetRuntimeDelegateExport[] = "hostfxr_get_runtime_delegate";

constexpr wchar_t kComponentActivatorAssembly[] = L"System.Private.CoreLib";
constexpr wchar_t kComponentActivatorType[] =
    L"Internal.Runtime.InteropServices.ComponentActivator";
constexpr wchar_t kComponentActivatorMethod[] = L"LoadAssemblyAndGetFunctionPointer";

constexpr wchar_t kBootstrapType[] =
    L"TsWeb.LocalHotload.Bootstrap.Entry, TsWeb.LocalHotload.Bootstrap";
constexpr wchar_t kBootstrapMethod[] = L"Enter";

// hostfxr_delegate_type::hdt_load_assembly_and_get_function_pointer
constexpr int kHostFxrLoadAssembly = 5;
// CoreCLR's sole default AppDomain has DefaultADID == 1 (version-scoped .NET 9 adapter).
constexpr DWORD kDefaultAppDomainId = 1;
// ICLRRuntimeHost2::CreateDelegate lives at byte offset 0x68 of the vtable.
constexpr std::size_t kCreateDelegateSlot = 13;

using GetClrRuntimeHostFn = HRESULT (*)(const GUID& iid, void** host);
// ICLRRuntimeHost2::CreateDelegate(DWORD appDomainID, LPCWSTR assembly, LPCWSTR type,
//                                  LPCWSTR method, INT_PTR* fnPtr)
using CreateDelegateFn = HRESULT (*)(void* self, DWORD appDomainId, const wchar_t* assemblyName,
                                    const wchar_t* typeName, const wchar_t* methodName,
                                    std::intptr_t* functionHandle);
using ReleaseFn = unsigned long (*)(void* self);
using HostFxrGetRuntimeDelegateFn = int (*)(void* hostContextHandle, int typeOfDelegate,
                                           void** delegate);
// Native shape of ComponentActivator.LoadAssemblyAndGetFunctionPointer (six pointers).
using LoadAssemblyAndGetFunctionPointerFn = int (*)(const wchar_t* assemblyPath,
                                                   const wchar_t* typeName,
                                                   const wchar_t* methodName,
                                                   const wchar_t* delegateTypeName, void* reserved,
                                                   void** functionHandle);
// ComponentActivator uses this delegate when delegateTypeName is null: int(nint, int).
using ComponentEntryPoint = int (*)(void* argument, int sizeBytes);

void* VTableSlot(void* instance, std::size_t index) {
  auto* table = *reinterpret_cast<void***>(instance);
  return table[index];
}

}  // namespace

// DllMain performs no runtime loading or managed work under the loader lock.
BOOL WINAPI DllMain(HINSTANCE, DWORD, LPVOID) { return TRUE; }

static DWORD bootstrap(void* argument, bool directCoreClr) {
  if (argument == nullptr) return 0xe001;
  const std::wstring blob(static_cast<const wchar_t*>(argument));
  const auto separator = blob.find(L'\n');
  if (separator == std::wstring::npos) return 0xe002;
  const auto assembly = blob.substr(0, separator);
  const auto request = blob.substr(separator + 1);

  // Use the already running host. Do not initialize another CLR or guess a global hostfxr
  // version when this process does not expose its active host.
  void* loader = nullptr;
  int status;
  if (directCoreClr) {
    HMODULE core = GetModuleHandleW(kCoreClrModule);
    if (core == nullptr) return 0xe010;
    auto getHost =
        reinterpret_cast<GetClrRuntimeHostFn>(GetProcAddress(core, kGetClrRuntimeHostExport));
    if (getHost == nullptr) return 0xe011;
    void* runtime = nullptr;
    status = getHost(kIidICLRRuntimeHost2, &runtime);
    if (status != 0 || runtime == nullptr) {
      return status != 0 ? static_cast<DWORD>(status) : 0xe012;
    }
    auto createDelegate = reinterpret_cast<CreateDelegateFn>(VTableSlot(runtime, kCreateDelegateSlot));
    if (createDelegate == nullptr) {
      reinterpret_cast<ReleaseFn>(VTableSlot(runtime, 2))(runtime);
      return 0xe012;
    }
    INT_PTR pointer = 0;
    status = createDelegate(runtime, kDefaultAppDomainId, kComponentActivatorAssembly,
                            kComponentActivatorType, kComponentActivatorMethod, &pointer);
    reinterpret_cast<ReleaseFn>(VTableSlot(runtime, 2))(runtime);
    loader = reinterpret_cast<void*>(pointer);
  } else {
    HMODULE host = GetModuleHandleW(kHostFxrModule);
    if (host == nullptr) return 0xe003;
    auto getDelegate = reinterpret_cast<HostFxrGetRuntimeDelegateFn>(
        GetProcAddress(host, kHostFxrGetRuntimeDelegateExport));
    if (getDelegate == nullptr) return 0xe004;
    status = getDelegate(nullptr, kHostFxrLoadAssembly, &loader);
  }
  if (status != 0 || loader == nullptr) return status != 0 ? static_cast<DWORD>(status) : 0xe005;

  void* entry = nullptr;
  status = reinterpret_cast<LoadAssemblyAndGetFunctionPointerFn>(loader)(
      assembly.c_str(), kBootstrapType, kBootstrapMethod, nullptr, nullptr, &entry);
  if (status != 0 || entry == nullptr) return status != 0 ? static_cast<DWORD>(status) : 0xe006;

  return static_cast<DWORD>(reinterpret_cast<ComponentEntryPoint>(entry)(
      const_cast<wchar_t*>(request.c_str()),
      static_cast<std::int32_t>((request.size() + 1) * sizeof(wchar_t))));
}

extern "C" __declspec(dllexport) DWORD WINAPI FirstLoadBootstrap(void* argument) {
  return bootstrap(argument, true);
}
