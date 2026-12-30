"""Remote source containment: open only a caller-verified catalog path on its actual handle.

This module serves verified text/source checks and R1c page rasters. It accepts
the internal verified path and SHA, never a remote path. Caller must recheck
active catalog membership and device consent before exposing any returned bytes.
No original data is written to disk or logged by this module.
"""
from __future__ import annotations

import hashlib
import os
import re
import stat
import time
from pathlib import Path

MAX_ORIGINAL_BYTES = 64 * 1024 * 1024
MAX_RASTER_BYTES = 2 * 1024 * 1024
TARGET_RASTER_BYTES = 512 * 1024
MAX_RASTER_SIDE = 1600
_REPARSE = 0x400


def _valid_parts(root: Path, registered: str | Path) -> tuple[Path, tuple[str, ...]]:
    root = root.resolve(strict=True)
    original = Path(registered)
    if not original.is_absolute() or ".." in original.parts:
        raise ValueError("unavailable")
    try:
        relative = original.relative_to(root)
    except ValueError:
        raise ValueError("unavailable") from None
    parts = relative.parts
    if not parts or any(not p or p in (".", "..") or ":" in p for p in parts):
        raise ValueError("unavailable")
    return root, parts


def _regular_without_reparse(info: os.stat_result, directory: bool = False) -> bool:
    mode = stat.S_ISDIR(info.st_mode) if directory else stat.S_ISREG(info.st_mode)
    return mode and not (getattr(info, "st_file_attributes", 0) & _REPARSE)


def _windows_open(root: Path, parts: tuple[str, ...]):
    import ctypes
    import msvcrt
    from ctypes import wintypes

    # No inherited handles, reparse point traversal, writable/delete sharing,
    # alternate data streams, or network device paths. Final handle path is
    # independently checked after opening, not just the pathname before open.
    path = root.joinpath(*parts)
    if not root.drive or str(root).startswith("\\\\"):
        raise ValueError("unavailable")
    current = root
    for idx, part in enumerate(parts):
        current = current / part
        if not _regular_without_reparse(current.lstat(), idx < len(parts) - 1):
            raise ValueError("unavailable")
    kernel = ctypes.WinDLL("kernel32", use_last_error=True)
    CreateFileW = kernel.CreateFileW
    CreateFileW.argtypes = [wintypes.LPCWSTR, wintypes.DWORD, wintypes.DWORD,
                            wintypes.LPVOID, wintypes.DWORD, wintypes.DWORD,
                            wintypes.HANDLE]
    CreateFileW.restype = wintypes.HANDLE
    CloseHandle = kernel.CloseHandle
    CloseHandle.argtypes = [wintypes.HANDLE]
    CloseHandle.restype = wintypes.BOOL
    GetFinalPathNameByHandleW = kernel.GetFinalPathNameByHandleW
    GetFinalPathNameByHandleW.argtypes = [wintypes.HANDLE, wintypes.LPWSTR,
                                         wintypes.DWORD, wintypes.DWORD]
    GetFinalPathNameByHandleW.restype = wintypes.DWORD
    handle = CreateFileW(str(path), 0x80000000, 0x1, None, 3,
                         0x00200000 | 0x08000000, None)
    if handle in (None, ctypes.c_void_p(-1).value):
        raise ValueError("unavailable")
    try:
        buf = ctypes.create_unicode_buffer(32768)
        n = GetFinalPathNameByHandleW(handle, buf, len(buf), 0)
        if not n or n >= len(buf):
            raise ValueError("unavailable")
        final = buf.value
        if final.startswith("\\\\?\\") and not final.startswith("\\\\?\\UNC\\"):
            final = final[4:]
        actual = Path(final)
        if actual != path or not actual.is_relative_to(root):
            raise ValueError("unavailable")
        fd = msvcrt.open_osfhandle(handle, os.O_RDONLY | os.O_BINARY)
        handle = None  # descriptor owns the Windows handle now
        try:
            return os.fdopen(fd, "rb")
        except BaseException:
            os.close(fd)
            raise
    finally:
        if handle is not None:
            CloseHandle(handle)


def _posix_open(root: Path, parts: tuple[str, ...]):
    # Traverse directory descriptors without following symlink components.
    # Fail closed on platforms without O_NOFOLLOW / directory-relative open.
    if not hasattr(os, "O_NOFOLLOW") or os.open not in os.supports_dir_fd:
        raise ValueError("unavailable")
    dirflags = os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW
    directory = os.open(root, dirflags)
    try:
        for part in parts[:-1]:
            child = os.open(part, dirflags, dir_fd=directory)
            os.close(directory)
            directory = child
        fd = os.open(parts[-1], os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK,
                     dir_fd=directory)
        try:
            if not _regular_without_reparse(os.fstat(fd)):
                raise ValueError("unavailable")
            proc = Path(f"/proc/self/fd/{fd}")
            if proc.exists() and proc.resolve(strict=True) != root.joinpath(*parts):
                raise ValueError("unavailable")
            return os.fdopen(fd, "rb")
        except BaseException:
            os.close(fd)
            raise
    finally:
        os.close(directory)


def verified_bytes(root: Path, registered: str | Path, sha256: str,
                   max_bytes: int = MAX_ORIGINAL_BYTES) -> bytes:
    """Return a bounded, exact verified snapshot, or a generic fail-closed error.

    Same-open-handle read, final handle containment, stat before/after, and
    independent SHA-256 equality; bytes are not exposed until all checks pass.
    Device-approved caller must additionally validate membership after the read.
    """
    if (not isinstance(sha256, str) or not re.fullmatch(r"[0-9a-f]{64}", sha256)
            or type(max_bytes) is not int or not 1 <= max_bytes <= MAX_ORIGINAL_BYTES):
        raise ValueError("unavailable")
    try:
        actual_root, parts = _valid_parts(Path(root), registered)
        opener = _windows_open if os.name == "nt" else _posix_open
        with opener(actual_root, parts) as source:
            before = os.fstat(source.fileno())
            if not _regular_without_reparse(before) or not 1 <= before.st_size <= max_bytes:
                raise ValueError("unavailable")
            payload = bytearray()
            digest = hashlib.sha256()
            while True:
                chunk = source.read(min(1024 * 1024, max_bytes + 1 - len(payload)))
                if not chunk:
                    break
                payload.extend(chunk)
                if len(payload) > max_bytes:
                    raise ValueError("unavailable")
                digest.update(chunk)
            after = os.fstat(source.fileno())
            if (len(payload) != before.st_size or after.st_size != before.st_size
                    or after.st_mtime_ns != before.st_mtime_ns
                    or after.st_ino != before.st_ino or after.st_dev != before.st_dev
                    or digest.hexdigest() != sha256):
                raise ValueError("unavailable")
        return bytes(payload)
    except (OSError, RuntimeError, ValueError):
        raise ValueError("unavailable") from None


def verify_digest(root: Path, registered: str | Path, sha256: str,
                  max_bytes: int = 512 * 1024 * 1024,
                  deadline: float | None = None) -> bool:
    """Streaming same-handle SHA check with no collected or returned bytes.

    deadline is an absolute time.monotonic() value. Callers recheck current
    catalog membership plus device grant after the read.
    """
    if (not isinstance(sha256, str) or not re.fullmatch(r"[0-9a-f]{64}", sha256)
            or type(max_bytes) is not int or not 1 <= max_bytes <= 512 * 1024 * 1024):
        return False
    if deadline is None:
        deadline = time.monotonic() + 25
    try:
        actual_root, parts = _valid_parts(Path(root), registered)
        opener = _windows_open if os.name == "nt" else _posix_open
        with opener(actual_root, parts) as source:
            before = os.fstat(source.fileno())
            if not _regular_without_reparse(before) or not 0 <= before.st_size <= max_bytes:
                return False
            digest = hashlib.sha256()
            total = 0
            while time.monotonic() < deadline:
                chunk = source.read(min(1024 * 1024, max_bytes + 1 - total))
                if not chunk:
                    break
                total += len(chunk)
                if total > max_bytes:
                    return False
                digest.update(chunk)
            else:
                return False
            after = os.fstat(source.fileno())
            return (time.monotonic() < deadline and total == before.st_size
                    and after.st_size == before.st_size and after.st_mtime_ns == before.st_mtime_ns
                    and after.st_ino == before.st_ino and after.st_dev == before.st_dev
                    and digest.hexdigest() == sha256)
    except (OSError, RuntimeError, ValueError):
        return False


def render_pdf_page(payload: bytes, ordinal: int) -> tuple[str, bytes]:
    """Bounded image of one verified PDF page. No original file release."""
    if (not isinstance(payload, bytes) or not 1 <= len(payload) <= MAX_ORIGINAL_BYTES
            or not payload.startswith(b"%PDF-") or type(ordinal) is not int or ordinal < 0):
        raise ValueError("unavailable")
    try:
        import fitz
        with fitz.open(stream=payload, filetype="pdf") as doc:
            if doc.needs_pass or ordinal >= doc.page_count:
                raise ValueError("unavailable")
            page = doc[ordinal]
            fallback = None
            for side in (MAX_RASTER_SIDE, 1200, 900, 640):
                scale = min(2.5, side / max(1, page.rect.width, page.rect.height))
                pix = page.get_pixmap(matrix=fitz.Matrix(scale, scale), alpha=False, annots=False)
                if max(pix.width, pix.height) > side + 1:
                    continue
                png = pix.tobytes("png")
                if len(png) <= TARGET_RASTER_BYTES:
                    return "image/png", png
                jpg = pix.tobytes("jpeg", jpg_quality=80)
                if len(jpg) <= TARGET_RASTER_BYTES:
                    return "image/jpeg", jpg
                # Prefer the highest resolution fallback below hard cap; on
                # normal mobile traffic aim for <=512 KiB before falling back.
                if fallback is None:
                    if len(png) <= MAX_RASTER_BYTES:fallback=("image/png", png)
                    elif len(jpg) <= MAX_RASTER_BYTES:fallback=("image/jpeg", jpg)
            if fallback:return fallback
    except Exception:
        raise ValueError("unavailable") from None
    raise ValueError("unavailable")


FILE_CHUNK = 256 * 1024
FILE_BATCH = 8


def _identity(info):
    return (info.st_dev, info.st_ino, info.st_size, info.st_mtime_ns)


class VerifiedStream:
    """One verified same-open-handle stream, never materializes a whole file.

    Windows denies writes/deletes for the descriptor lifetime. POSIX reads via
    no-follow dirfd traversal; final hash rechecks the same handle plus caller
    current catalogue/path, independently of running transfer hash.
    """
    def __init__(self, root, registered, sha256, allowed=lambda: True, deadline=None):
        self.source=None;self.total=0;self.running=hashlib.sha256();self.expected=sha256
        if not isinstance(sha256,str) or not re.fullmatch(r'[0-9a-f]{64}',sha256):raise ValueError('unavailable')
        if deadline is None:deadline=time.monotonic()+25
        try:
            root,parts=_valid_parts(Path(root),registered)
            self.path=root.joinpath(*parts)
            self.source=(_windows_open if os.name=='nt' else _posix_open)(root,parts)
            self.before=os.fstat(self.source.fileno());self.size=self.before.st_size
            if not _regular_without_reparse(self.before) or not 1<=self.size<=MAX_ORIGINAL_BYTES:raise ValueError('unavailable')
            self._digest(allowed,deadline)
            self.source.seek(0)
        except (OSError,RuntimeError,ValueError):self.close();raise ValueError('unavailable') from None

    def close(self):
        source=self.source;self.source=None
        if source:
            try:source.close()
            except OSError:pass

    def check(self):
        if not self.source or self.source.closed:raise ValueError('unavailable')
        try:
            actual=os.fstat(self.source.fileno());live=self.path.lstat()
            if not _regular_without_reparse(live) or _identity(actual)!=_identity(self.before) or _identity(live)!=_identity(self.before):raise ValueError('version')
        except OSError:raise ValueError('version') from None

    def _digest(self,allowed,deadline):
        self.check();self.source.seek(0);digest=hashlib.sha256();total=0
        while allowed() and time.monotonic()<deadline:
            block=self.source.read(1024*1024)
            if not block:break
            digest.update(block);total+=len(block)
            if total>self.size:raise ValueError('version')
        else:raise ValueError('unavailable')
        self.check()
        if total!=self.size or digest.hexdigest()!=self.expected or not allowed():raise ValueError('version')

    def batch(self,count,allowed=lambda:True):
        if type(count) is not int or not 1<=count<=FILE_BATCH:raise ValueError('invalid')
        self.check();frames=[]
        for _ in range(count):
            if not allowed():raise ValueError('unavailable')
            n=min(FILE_CHUNK,self.size-self.total)
            if n<=0:break
            block=self.source.read(n)
            if len(block)!=n:raise ValueError('version')
            self.running.update(block);self.total+=n;frames.append(block)
        self.check()
        if self.total==self.size:
            if self.running.hexdigest()!=self.expected or self.source.read(1):raise ValueError('version')
            # Rehash from this exact descriptor before final bytes leave PC.
            self._digest(allowed,time.monotonic()+15)
        if not frames or not allowed():raise ValueError('unavailable')
        return frames
