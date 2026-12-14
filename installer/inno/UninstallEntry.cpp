// Only installed for machine-wide copies. Keep Inno's numbered log, engine,
// cancellation and cleanup together. Never accept an executable path from argv.
#define WIN32_LEAN_AND_MEAN
#include <windows.h>
#include <wincrypt.h>
#include <strsafe.h>
#include "UninstallConfig.h"

#ifdef CINNA_QA
static const HKEY hive = HKEY_CURRENT_USER;
#else
static const HKEY hive = HKEY_LOCAL_MACHINE;
#endif

template<size_t N> static bool readValue(const wchar_t *value, wchar_t (&out)[N]) {
    DWORD size = sizeof(out);
    return RegGetValueW(hive, uninstallKey, value,
        RRF_RT_REG_SZ | RRF_SUBKEY_WOW6464KEY, nullptr, out, &size) == ERROR_SUCCESS &&
        size >= sizeof(wchar_t) && size == (wcslen(out) + 1) * sizeof(wchar_t);
}

static bool verify(HANDLE file, const wchar_t *expected) {
    LARGE_INTEGER size;
    if (!GetFileSizeEx(file, &size) || size.QuadPart < 1 || size.QuadPart > 64 * 1024 * 1024)
        return false;
    HANDLE mapping = CreateFileMappingW(file, nullptr, PAGE_READONLY, 0, 0, nullptr);
    if (!mapping) return false;
    auto data = static_cast<const BYTE *>(MapViewOfFile(mapping, FILE_MAP_READ, 0, 0, 0));
    CloseHandle(mapping);
    if (!data) return false;
    BYTE digest[32];
    DWORD bytes = sizeof(digest);
    BOOL hashed = CryptHashCertificate2(L"SHA256", 0, nullptr, data, size.LowPart, digest, &bytes);
    UnmapViewOfFile(data);
    if (!hashed || bytes != sizeof(digest)) return false;
    wchar_t hex[65] = {};
    for (size_t i = 0; i < bytes; ++i)
        StringCchPrintfW(hex + 2 * i, 3, L"%02x", static_cast<unsigned>(digest[i]));
    return !_wcsicmp(hex, expected);
}

static int launch(bool quiet) {
    wchar_t self[1024], directory[1024], name[32], hash[65];
    DWORD length = GetModuleFileNameW(nullptr, self, ARRAYSIZE(self));
    if (!length || length >= ARRAYSIZE(self) || !readValue(L"InstallLocation", directory) ||
        !readValue(L"CinnaUninstallEngine", name) || !readValue(L"CinnaUninstallSHA256", hash))
        return ERROR_INVALID_DATA;
    wchar_t *leaf = wcsrchr(self, L'\\');
    if (!leaf || _wcsicmp(leaf + 1, entryName)) return ERROR_INVALID_NAME;
    *leaf = 0;
    size_t n = wcslen(directory);
    if (n && directory[n - 1] == L'\\') directory[n - 1] = 0;
    if (_wcsicmp(directory, self) || wcslen(name) != 12 || _wcsnicmp(name, L"unins", 5) ||
        wcsspn(name + 5, L"0123456789") != 3 || _wcsicmp(name + 8, L".exe"))
        return ERROR_INVALID_NAME;
    wchar_t path[1100], command[1200];
    if (FAILED(StringCchPrintfW(path, ARRAYSIZE(path), L"%ls\\%ls", self, name)) ||
        FAILED(StringCchPrintfW(command, ARRAYSIZE(command), L"\"%ls\"%ls", path,
           quiet ? L" /VERYSILENT /SUPPRESSMSGBOXES /NORESTART" : L"")))
        return ERROR_INVALID_NAME;
    HANDLE file = CreateFileW(path, GENERIC_READ, FILE_SHARE_READ, nullptr, OPEN_EXISTING,
        FILE_FLAG_OPEN_REPARSE_POINT, nullptr);
    if (file == INVALID_HANDLE_VALUE) return GetLastError();
    BY_HANDLE_FILE_INFORMATION info;
    int result = ERROR_INVALID_DATA;
    if (GetFileInformationByHandle(file, &info) &&
        !(info.dwFileAttributes & (FILE_ATTRIBUTE_REPARSE_POINT | FILE_ATTRIBUTE_DIRECTORY)) &&
        verify(file, hash)) {
        STARTUPINFOW start = { sizeof(start) };
        PROCESS_INFORMATION proc = {};
        // Inno takes over immediately. Its uninstaller needs to remove this entry too.
        if (CreateProcessW(path, command, nullptr, nullptr, FALSE, 0, nullptr, self, &start, &proc)) {
            CloseHandle(proc.hThread);
            CloseHandle(proc.hProcess);
            result = ERROR_SUCCESS;
        } else result = GetLastError();
    }
    CloseHandle(file);
    return result;
}

int WINAPI wWinMain(HINSTANCE, HINSTANCE, LPWSTR args, int) {
    const bool quiet = !_wcsicmp(args, L"/SILENT");
    if (*args && !quiet) return ERROR_INVALID_PARAMETER;
    const int result = launch(quiet);
    if (result && !quiet)
        MessageBoxW(nullptr, L"无法验证或启动卸载程序。请使用原安装包修复后重试。", entryName,
                    MB_OK | MB_ICONERROR);
    return result;
}
