"""PyInstaller entry point for the private Electron-owned transfer worker."""
from landrop.worker import main

if __name__ == '__main__':
    raise SystemExit(main())
