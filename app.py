"""
Finder — Gestor de Links Desktop (Baseado em guyariely/finder-clone + pywebview)

Instalação da dependência necessária:
    pip install pywebview

Execução:
    python app.py
"""

from __future__ import annotations

import ctypes
import json
import os
import sys
import threading
import uuid
from datetime import datetime
from pathlib import Path
from typing import Any, Dict, List, Optional, Set, Tuple
from urllib.parse import urlparse

import webview


# =============================================================================
# 1. CONSTANTES E CAMINHOS (ARRANQUE RÁPIDO E CACHE PERSISTENTE)
# =============================================================================


def get_bundle_dir() -> Path:
    """Diretório dos recursos empacotados (ui/index.html, CSS, JS, icon.ico)."""
    if getattr(sys, "frozen", False):
        return Path(getattr(sys, "_MEIPASS", Path(sys.executable).resolve().parent))
    return Path(__file__).resolve().parent


def get_app_data_dir() -> Path:
    """Diretório persistente da aplicação em %LOCALAPPDATA%\\FinderLinks."""
    local_appdata = os.environ.get("LOCALAPPDATA") or str(Path.home())
    app_dir = os.path.join(local_appdata, "FinderLinks")
    os.makedirs(app_dir, exist_ok=True)
    return Path(app_dir)


BUNDLE_DIR = get_bundle_dir()
DATA_DIR = get_app_data_dir()
WEBVIEW_CACHE_DIR = os.path.join(str(DATA_DIR), "webview_cache")

UI_INDEX_HTML = BUNDLE_DIR / "ui" / "index.html"
APP_ICON_ICO = BUNDLE_DIR / "icon.ico"
DEFAULT_DB_PATH = DATA_DIR / "dados_finder.json"

APP_TITLE = "Finder — Links"


# =============================================================================
# 2. UTILITÁRIOS (DATA, URLS E CLIPBOARD NATIVO WINDOWS)
# =============================================================================


def now_iso() -> str:
    return datetime.now().isoformat(timespec="seconds")


def normalize_url(raw_url: str) -> str:
    """Garante esquema válido no URL (predefinindo https://)."""
    url = raw_url.strip()
    if not url:
        return ""
    parsed = urlparse(url)
    if not parsed.scheme:
        return f"https://{url}"
    if parsed.scheme and not parsed.netloc and parsed.scheme.lower() not in (
        "mailto",
        "tel",
        "file",
        "about",
        "javascript",
    ):
        if "." in url or ":" in url:
            return f"https://{url}"
    return url


def copy_text_to_windows_clipboard(text: str) -> bool:
    """Copia texto Unicode para a área de transferência do Windows de forma fiável."""
    if sys.platform.startswith("win"):
        try:
            user32 = ctypes.windll.user32
            kernel32 = ctypes.windll.kernel32

            CF_UNICODETEXT = 13
            GMEM_MOVEABLE = 0x0002

            kernel32.GlobalAlloc.argtypes = [ctypes.c_uint, ctypes.c_size_t]
            kernel32.GlobalAlloc.restype = ctypes.c_void_p
            kernel32.GlobalLock.argtypes = [ctypes.c_void_p]
            kernel32.GlobalLock.restype = ctypes.c_void_p
            kernel32.GlobalUnlock.argtypes = [ctypes.c_void_p]
            kernel32.GlobalUnlock.restype = ctypes.c_bool
            kernel32.GlobalFree.argtypes = [ctypes.c_void_p]
            user32.OpenClipboard.argtypes = [ctypes.c_void_p]
            user32.OpenClipboard.restype = ctypes.c_bool
            user32.EmptyClipboard.restype = ctypes.c_bool
            user32.SetClipboardData.argtypes = [ctypes.c_uint, ctypes.c_void_p]
            user32.SetClipboardData.restype = ctypes.c_void_p
            user32.CloseClipboard.restype = ctypes.c_bool

            if not user32.OpenClipboard(None):
                raise OSError("OpenClipboard ocupado")

            h_global = None
            try:
                user32.EmptyClipboard()
                encoded = text.encode("utf-16-le") + b"\x00\x00"
                h_global = kernel32.GlobalAlloc(GMEM_MOVEABLE, len(encoded))
                if not h_global:
                    raise MemoryError("GlobalAlloc falhou")
                ptr = kernel32.GlobalLock(h_global)
                if not ptr:
                    raise MemoryError("GlobalLock falhou")
                try:
                    ctypes.memmove(ptr, encoded, len(encoded))
                finally:
                    kernel32.GlobalUnlock(h_global)

                if not user32.SetClipboardData(CF_UNICODETEXT, h_global):
                    raise OSError("SetClipboardData falhou")
                h_global = None
                return True
            finally:
                if h_global:
                    kernel32.GlobalFree(h_global)
                user32.CloseClipboard()
        except Exception:
            try:
                import subprocess

                subprocess.run(
                    ["clip"],
                    input=text.encode("utf-16-le"),
                    check=True,
                    creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
                )
                return True
            except Exception:
                return False

    return False


# =============================================================================
# 3. ARMAZENAMENTO LOCAL (dados_finder.json — CARREGAMENTO PREGUIÇOSO)
# =============================================================================


class FinderStore:
    """Base de dados hierárquica local em JSON com gravação atómica imediata."""

    SCHEMA_VERSION = 1

    def __init__(self, db_path: Optional[Path] = None, lazy: bool = False) -> None:
        self.db_path: Path = Path(db_path) if db_path is not None else DEFAULT_DB_PATH
        self.folders: List[Dict[str, Any]] = []
        self.links: List[Dict[str, Any]] = []
        self._loaded: bool = False
        if not lazy:
            self._ensure_loaded()

    def _ensure_loaded(self) -> None:
        if not self._loaded:
            self.load()
            self._loaded = True

    def load(self) -> None:
        if not self.db_path.exists():
            self._seed_defaults()
            self.save()
            return

        try:
            raw = self.db_path.read_text(encoding="utf-8")
            data = json.loads(raw) if raw.strip() else {}
            if not isinstance(data, dict):
                raise ValueError("Formato inválido em dados_finder.json")
            folders = data.get("folders", [])
            links = data.get("links", [])
            if not isinstance(folders, list) or not isinstance(links, list):
                raise ValueError("Formato inválido em dados_finder.json")
            self.folders = folders
            self.links = links
            self._sanitize_references()
        except Exception:
            # Ficheiro existente nunca é sobrescrito com dados de exemplo
            self.folders = []
            self.links = []

    def _sanitize_references(self) -> None:
        valid_ids = {f["id"] for f in self.folders if "id" in f}
        for folder in self.folders:
            if folder.get("parent_id") not in valid_ids:
                folder["parent_id"] = None
            folder.setdefault("created_at", now_iso())
        for link in self.links:
            if link.get("folder_id") not in valid_ids:
                link["folder_id"] = None
            link.setdefault("created_at", now_iso())

    def save(self) -> None:
        payload = {
            "version": self.SCHEMA_VERSION,
            "updated_at": now_iso(),
            "folders": self.folders,
            "links": self.links,
        }
        serialized = json.dumps(payload, ensure_ascii=False, indent=2)
        self.db_path.parent.mkdir(parents=True, exist_ok=True)
        tmp_path = self.db_path.with_suffix(".json.tmp")
        with open(tmp_path, "w", encoding="utf-8") as fh:
            fh.write(serialized)
            fh.flush()
            os.fsync(fh.fileno())
        os.replace(tmp_path, self.db_path)

    def _seed_defaults(self) -> None:
        ts = now_iso()
        f_projetos = str(uuid.uuid4())
        f_ferramentas = str(uuid.uuid4())
        f_estudos = str(uuid.uuid4())
        f_trabalho = str(uuid.uuid4())

        self.folders = [
            {"id": f_projetos, "name": "Projetos", "parent_id": None, "created_at": ts},
            {"id": f_ferramentas, "name": "Ferramentas", "parent_id": f_projetos, "created_at": ts},
            {"id": f_estudos, "name": "Estudos", "parent_id": None, "created_at": ts},
            {"id": f_trabalho, "name": "Trabalho", "parent_id": None, "created_at": ts},
        ]

        self.links = [
            {
                "id": str(uuid.uuid4()),
                "title": "Apple",
                "url": "https://www.apple.com",
                "folder_id": None,
                "created_at": ts,
            },
            {
                "id": str(uuid.uuid4()),
                "title": "Google",
                "url": "https://www.google.com",
                "folder_id": None,
                "created_at": ts,
            },
            {
                "id": str(uuid.uuid4()),
                "title": "YouTube",
                "url": "https://www.youtube.com",
                "folder_id": None,
                "created_at": ts,
            },
            {
                "id": str(uuid.uuid4()),
                "title": "Figma",
                "url": "https://www.figma.com",
                "folder_id": f_projetos,
                "created_at": ts,
            },
            {
                "id": str(uuid.uuid4()),
                "title": "Notion",
                "url": "https://www.notion.so",
                "folder_id": f_projetos,
                "created_at": ts,
            },
            {
                "id": str(uuid.uuid4()),
                "title": "GitHub",
                "url": "https://github.com",
                "folder_id": f_ferramentas,
                "created_at": ts,
            },
            {
                "id": str(uuid.uuid4()),
                "title": "VS Code Docs",
                "url": "https://code.visualstudio.com/docs",
                "folder_id": f_ferramentas,
                "created_at": ts,
            },
            {
                "id": str(uuid.uuid4()),
                "title": "Python Docs",
                "url": "https://docs.python.org/pt-br/3/",
                "folder_id": f_estudos,
                "created_at": ts,
            },
            {
                "id": str(uuid.uuid4()),
                "title": "MDN Web Docs",
                "url": "https://developer.mozilla.org",
                "folder_id": f_estudos,
                "created_at": ts,
            },
            {
                "id": str(uuid.uuid4()),
                "title": "Google Drive",
                "url": "https://drive.google.com",
                "folder_id": f_trabalho,
                "created_at": ts,
            },
        ]

    # ------------------------------------------------------------------
    # Consultas
    # ------------------------------------------------------------------

    def get_folder(self, folder_id: Optional[str]) -> Optional[Dict[str, Any]]:
        self._ensure_loaded()
        if folder_id is None:
            return None
        for folder in self.folders:
            if folder["id"] == folder_id:
                return folder
        return None

    def get_breadcrumbs(self, folder_id: Optional[str]) -> List[Dict[str, Optional[str]]]:
        self._ensure_loaded()
        trail: List[Dict[str, Optional[str]]] = []
        visited: Set[str] = set()
        curr_id = folder_id
        while curr_id is not None and curr_id not in visited:
            visited.add(curr_id)
            folder = self.get_folder(curr_id)
            if folder is None:
                break
            trail.append({"id": folder["id"], "name": folder["name"]})
            curr_id = folder.get("parent_id")
        trail.reverse()
        return [{"id": None, "name": "Início"}] + trail

    def list_directory(self, folder_id: Optional[str] = None) -> Dict[str, Any]:
        self._ensure_loaded()
        if folder_id is not None and self.get_folder(folder_id) is None:
            folder_id = None

        current_folder = self.get_folder(folder_id)
        parent_id = current_folder.get("parent_id") if current_folder else None

        child_folders = [
            f for f in self.folders if f.get("parent_id") == folder_id
        ]
        child_folders.sort(key=lambda f: f["name"].casefold())

        child_links = [
            l for l in self.links if l.get("folder_id") == folder_id
        ]
        child_links.sort(key=lambda l: l["title"].casefold())

        return {
            "current_folder_id": folder_id,
            "parent_id": parent_id,
            "breadcrumbs": self.get_breadcrumbs(folder_id),
            "folders": child_folders,
            "links": child_links,
        }

    def get_descendant_folder_ids(self, folder_id: str) -> Set[str]:
        self._ensure_loaded()
        descendants: Set[str] = set()
        stack = [folder_id]
        while stack:
            current = stack.pop()
            for f in self.folders:
                if f.get("parent_id") == current and f["id"] not in descendants:
                    descendants.add(f["id"])
                    stack.append(f["id"])
        return descendants

    def count_recursive_contents(self, folder_id: str) -> Tuple[int, int]:
        self._ensure_loaded()
        descendants = self.get_descendant_folder_ids(folder_id)
        all_ids = descendants | {folder_id}
        total_links = sum(1 for l in self.links if l.get("folder_id") in all_ids)
        return len(descendants), total_links

    # ------------------------------------------------------------------
    # CRUD Pastas
    # ------------------------------------------------------------------

    def create_folder(self, name: str, parent_id: Optional[str] = None) -> Dict[str, Any]:
        self._ensure_loaded()
        clean_name = name.strip()
        if not clean_name:
            raise ValueError("O nome da pasta não pode estar vazio.")
        if parent_id is not None and self.get_folder(parent_id) is None:
            raise ValueError("A pasta pai não existe.")

        folder = {
            "id": str(uuid.uuid4()),
            "name": clean_name,
            "parent_id": parent_id,
            "created_at": now_iso(),
        }
        self.folders.append(folder)
        self.save()
        return folder

    def rename_folder(self, folder_id: str, new_name: str) -> Dict[str, Any]:
        self._ensure_loaded()
        clean_name = new_name.strip()
        if not clean_name:
            raise ValueError("O nome da pasta não pode estar vazio.")
        folder = self.get_folder(folder_id)
        if folder is None:
            raise ValueError("Pasta não encontrada.")
        folder["name"] = clean_name
        self.save()
        return folder

    def delete_folder(self, folder_id: str) -> Tuple[int, int]:
        self._ensure_loaded()
        if self.get_folder(folder_id) is None:
            return 0, 0
        to_remove = self.get_descendant_folder_ids(folder_id) | {folder_id}
        removed_folders = sum(1 for f in self.folders if f["id"] in to_remove)
        removed_links = sum(1 for l in self.links if l.get("folder_id") in to_remove)
        self.folders = [f for f in self.folders if f["id"] not in to_remove]
        self.links = [l for l in self.links if l.get("folder_id") not in to_remove]
        self.save()
        return removed_folders, removed_links

    # ------------------------------------------------------------------
    # CRUD Links
    # ------------------------------------------------------------------

    def create_link(
        self, title: str, url: str, folder_id: Optional[str] = None
    ) -> Dict[str, Any]:
        self._ensure_loaded()
        clean_title = title.strip()
        clean_url = normalize_url(url)
        if not clean_title:
            raise ValueError("O nome do link não pode estar vazio.")
        if not clean_url:
            raise ValueError("O URL do link não pode estar vazio.")
        if folder_id is not None and self.get_folder(folder_id) is None:
            raise ValueError("A pasta selecionada não existe.")

        link = {
            "id": str(uuid.uuid4()),
            "title": clean_title,
            "url": clean_url,
            "folder_id": folder_id,
            "created_at": now_iso(),
        }
        self.links.append(link)
        self.save()
        return link

    def update_link(self, link_id: str, title: str, url: str) -> Dict[str, Any]:
        self._ensure_loaded()
        clean_title = title.strip()
        clean_url = normalize_url(url)
        if not clean_title:
            raise ValueError("O nome do link não pode estar vazio.")
        if not clean_url:
            raise ValueError("O URL do link não pode estar vazio.")

        for link in self.links:
            if link["id"] == link_id:
                link["title"] = clean_title
                link["url"] = clean_url
                self.save()
                return link
        raise ValueError("Link não encontrado.")

    def delete_link(self, link_id: str) -> bool:
        self._ensure_loaded()
        before = len(self.links)
        self.links = [l for l in self.links if l["id"] != link_id]
        if len(self.links) != before:
            self.save()
            return True
        return False


# =============================================================================
# 4. PONTE JS ↔ PYTHON (pywebview js_api)
# =============================================================================


class FinderAPI:
    """API exposta ao frontend HTML/JS via pywebview (atributos internos prefixados com _)."""

    def __init__(self, db_path: Optional[Path] = None, lazy: bool = True) -> None:
        self._store = FinderStore(db_path=db_path, lazy=lazy)
        self._lock = threading.Lock()

    def get_directory(self, folder_id: Optional[str] = None) -> Dict[str, Any]:
        with self._lock:
            return self._store.list_directory(folder_id)

    def create_folder(self, name: str, parent_id: Optional[str] = None) -> Dict[str, Any]:
        try:
            with self._lock:
                folder = self._store.create_folder(name=name, parent_id=parent_id)
            return {"ok": True, "folder": folder}
        except Exception as exc:
            return {"ok": False, "error": str(exc)}

    def rename_folder(self, folder_id: str, name: str) -> Dict[str, Any]:
        try:
            with self._lock:
                folder = self._store.rename_folder(folder_id=folder_id, new_name=name)
            return {"ok": True, "folder": folder}
        except Exception as exc:
            return {"ok": False, "error": str(exc)}

    def get_folder_delete_info(self, folder_id: str) -> Dict[str, int]:
        with self._lock:
            subfolders, links = self._store.count_recursive_contents(folder_id)
        return {"subfolders": subfolders, "links": links}

    def delete_folder(self, folder_id: str) -> Dict[str, Any]:
        try:
            with self._lock:
                rf, rl = self._store.delete_folder(folder_id)
            return {"ok": True, "removed_folders": rf, "removed_links": rl}
        except Exception as exc:
            return {"ok": False, "error": str(exc)}

    def create_link(
        self, title: str, url: str, folder_id: Optional[str] = None
    ) -> Dict[str, Any]:
        try:
            with self._lock:
                link = self._store.create_link(title=title, url=url, folder_id=folder_id)
            return {"ok": True, "link": link}
        except Exception as exc:
            return {"ok": False, "error": str(exc)}

    def update_link(self, link_id: str, title: str, url: str) -> Dict[str, Any]:
        try:
            with self._lock:
                link = self._store.update_link(link_id=link_id, title=title, url=url)
            return {"ok": True, "link": link}
        except Exception as exc:
            return {"ok": False, "error": str(exc)}

    def delete_link(self, link_id: str) -> Dict[str, Any]:
        try:
            with self._lock:
                deleted = self._store.delete_link(link_id)
            return {"ok": deleted}
        except Exception as exc:
            return {"ok": False, "error": str(exc)}

    def open_url(self, url: str) -> bool:
        try:
            import webbrowser

            return bool(webbrowser.open(normalize_url(url)))
        except Exception:
            return False

    def copy_to_clipboard(self, text: str) -> bool:
        return copy_text_to_windows_clipboard(text)


# =============================================================================
# 5. PONTO DE ENTRADA NATIVO (ARRANQUE IMEDIATO + WEBVIEW2 PERSISTENTE)
# =============================================================================


def main() -> None:
    os.makedirs(WEBVIEW_CACHE_DIR, exist_ok=True)
    api = FinderAPI(lazy=True)

    webview.create_window(
        APP_TITLE,
        url=str(UI_INDEX_HTML),
        js_api=api,
        width=960,
        height=640,
        min_size=(640, 440),
        background_color="#FFFFFF",
    )

    icon_path = str(APP_ICON_ICO) if APP_ICON_ICO.exists() else None
    webview.start(
        gui="edgechromium",
        debug=False,
        icon=icon_path,
        private_mode=False,
        storage_path=WEBVIEW_CACHE_DIR,
    )


if __name__ == "__main__":
    main()
