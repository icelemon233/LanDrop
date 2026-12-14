// Machine-wide installs request elevation through Inno's own loader. Copy
// and verify off the UI thread, keeping the source and entry locked against
// modification until Inno takes over. The per-user path needs no staging.
struct SetupEntry {
  wchar_t source[2048], path[2048], command[4096];
  HANDLE preparing, file;
  bool created;
};

static void finishSetupEntry(SetupEntry &entry) {
  if (entry.preparing) {
    WaitForSingleObject(entry.preparing, INFINITE);
    CloseHandle(entry.preparing);
    entry.preparing = nullptr;
  }
  if (entry.file && entry.file != INVALID_HANDLE_VALUE) CloseHandle(entry.file);
  entry.file = nullptr;
  if (!entry.created) return;
  SetFileAttributesW(entry.path, FILE_ATTRIBUTE_NORMAL);
  if (DeleteFileW(entry.path)) {
    auto end = wcsrchr(entry.path, L'\\');
    if (end) { *end = 0; RemoveDirectoryW(entry.path); }
  }
  entry.created = false;
}

static bool sameSetup(HANDLE original, HANDLE copy, volatile LONG *cancel) {
  BY_HANDLE_FILE_INFORMATION info;
  if (!GetFileInformationByHandle(copy, &info) ||
      (info.dwFileAttributes & (FILE_ATTRIBUTE_REPARSE_POINT | FILE_ATTRIBUTE_DIRECTORY))) return false;
  BYTE a[65536], b[65536];
  DWORD na, nb;
  while (!InterlockedCompareExchange(cancel, 0, 0)) {
    if (!ReadFile(original, a, sizeof(a), &na, nullptr) ||
        !ReadFile(copy, b, sizeof(b), &nb, nullptr) || na != nb || memcmp(a, b, na)) return false;
    if (!na) return true;
  }
  return false;
}

static bool stageSetup(SetupEntry &entry, volatile LONG *cancel) {
  HANDLE original = CreateFileW(entry.source, GENERIC_READ, FILE_SHARE_READ, nullptr,
                                OPEN_EXISTING, FILE_FLAG_SEQUENTIAL_SCAN, nullptr);
  if (original == INVALID_HANDLE_VALUE) return false;
  bool verified = false;
  if (CopyFileW(entry.source, entry.path, TRUE)) {
    entry.created = true;
    entry.file = CreateFileW(entry.path, GENERIC_READ, FILE_SHARE_READ, nullptr,
                             OPEN_EXISTING, FILE_FLAG_OPEN_REPARSE_POINT | FILE_FLAG_SEQUENTIAL_SCAN, nullptr);
    verified = entry.file != INVALID_HANDLE_VALUE && sameSetup(original, entry.file, cancel);
  }
  CloseHandle(original);
  return verified;
}
