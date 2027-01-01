#include <windows.h>
#include <node_api.h>

static napi_value open_console(napi_env env, napi_callback_info info) {
    if (GetConsoleWindow() == NULL && !AllocConsole()) {
        napi_throw_error(env, NULL, "Cannot allocate the Dimensions console");
        return NULL;
    }
    SetConsoleTitleW(L"TSWeb Dimensions Proxy - port 17777");
    DWORD mode;
    HANDLE input = CreateFileW(L"CONIN$", GENERIC_READ | GENERIC_WRITE, FILE_SHARE_READ | FILE_SHARE_WRITE, NULL, OPEN_EXISTING, 0, NULL);
    if (input != INVALID_HANDLE_VALUE) {
        if (GetConsoleMode(input, &mode)) SetConsoleMode(input, (mode | ENABLE_EXTENDED_FLAGS) & ~ENABLE_QUICK_EDIT_MODE);
        CloseHandle(input);
    }
    ShowWindow(GetConsoleWindow(), SW_SHOW);
    napi_value result;
    napi_get_boolean(env, 1, &result);
    return result;
}

static napi_value write_console(napi_env env, napi_callback_info info) {
    napi_value args[1], result;
    size_t argc = 1, length = 0;
    napi_get_cb_info(env, info, &argc, args, NULL, NULL);
    if (argc != 1 || napi_get_value_string_utf16(env, args[0], NULL, 0, &length) != napi_ok || length > 4096) {
        napi_throw_type_error(env, NULL, "Expected console text under 4096 UTF-16 units"); return NULL;
    }
    char16_t text[4097];
    napi_get_value_string_utf16(env, args[0], text, 4097, &length);
    HANDLE output = CreateFileW(L"CONOUT$", GENERIC_WRITE, FILE_SHARE_READ | FILE_SHARE_WRITE, NULL, OPEN_EXISTING, 0, NULL);
    DWORD written = 0;
    BOOL ok = output != INVALID_HANDLE_VALUE && WriteConsoleW(output, text, (DWORD)length, &written, NULL);
    if (output != INVALID_HANDLE_VALUE) CloseHandle(output);
    if (!ok) { napi_throw_error(env, NULL, "Console write failed"); return NULL; }
    napi_get_boolean(env, 1, &result); return result;
}

static napi_value init(napi_env env, napi_value exports) {
    napi_value function;
    napi_create_function(env, "openConsole", NAPI_AUTO_LENGTH, open_console, NULL, &function);
    napi_set_named_property(env, exports, "openConsole", function);
    napi_create_function(env, "writeConsole", NAPI_AUTO_LENGTH, write_console, NULL, &function);
    napi_set_named_property(env, exports, "writeConsole", function);
    return exports;
}

NAPI_MODULE(dimensions_console, init)
