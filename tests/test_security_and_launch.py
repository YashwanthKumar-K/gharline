"""Tests for security headers, static launch files, and SPA fallback routing."""

from __future__ import annotations

import shutil
import xml.etree.ElementTree as ET
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

import backend.main as main_module
from backend.config import REPO_ROOT
from backend.db import init_db

EXPECTED_BASE_HEADERS = {
    "x-content-type-options": "nosniff",
    "x-frame-options": "DENY",
    "referrer-policy": "strict-origin-when-cross-origin",
    "permissions-policy": "microphone=(self), camera=(self), geolocation=()",
}
EXPECTED_HSTS = "max-age=31536000; includeSubDomains"
PUBLIC_DIR = REPO_ROOT / "frontend" / "public"
INDEX_HTML = "<!doctype html><html><body><div id='root'>GharLine SPA</div></body></html>"


def _assert_base_security_headers(headers) -> None:
    for name, value in EXPECTED_BASE_HEADERS.items():
        assert headers.get(name) == value, f"Expected {name}={value!r}, got {headers.get(name)!r}"


@pytest.fixture()
def dist_dir(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Path:
    fake_dist = tmp_path / "dist"
    fake_dist.mkdir()
    (fake_dist / "index.html").write_text(INDEX_HTML, encoding="utf-8")
    shutil.copyfile(PUBLIC_DIR / "robots.txt", fake_dist / "robots.txt")
    shutil.copyfile(PUBLIC_DIR / "sitemap.xml", fake_dist / "sitemap.xml")

    db_file = tmp_path / "launch.db"
    monkeypatch.setenv("GHARLINE_DB_PATH", str(db_file))
    init_db(db_file)
    monkeypatch.setattr(main_module, "FRONTEND_DIST_DIR", fake_dist.resolve())
    return fake_dist


def test_security_headers_http_omits_hsts(dist_dir: Path) -> None:
    with TestClient(main_module.app, base_url="http://testserver") as client:
        res = client.get("/api/health")
        assert res.status_code == 200
        _assert_base_security_headers(res.headers)
        assert "strict-transport-security" not in res.headers

        explicit_http = client.get("/api/health", headers={"X-Forwarded-Proto": "http"})
        assert explicit_http.status_code == 200
        _assert_base_security_headers(explicit_http.headers)
        assert "strict-transport-security" not in explicit_http.headers


def test_security_headers_https_and_forwarded_proto_set_hsts(dist_dir: Path) -> None:
    with TestClient(main_module.app, base_url="http://testserver") as client:
        res = client.get("/api/health", headers={"X-Forwarded-Proto": "https"})
        assert res.status_code == 200
        _assert_base_security_headers(res.headers)
        assert res.headers.get("strict-transport-security") == EXPECTED_HSTS

        chain_res = client.get(
            "/api/health", headers={"X-Forwarded-Proto": "HTTPS, http"}
        )
        assert chain_res.status_code == 200
        assert chain_res.headers.get("strict-transport-security") == EXPECTED_HSTS

    with TestClient(main_module.app, base_url="https://testserver") as https_client:
        direct_https = https_client.get("/api/health")
        assert direct_https.status_code == 200
        _assert_base_security_headers(direct_https.headers)
        assert direct_https.headers.get("strict-transport-security") == EXPECTED_HSTS


def test_static_robots_and_sitemap_served_from_dist(dist_dir: Path) -> None:
    with TestClient(main_module.app, base_url="http://testserver") as client:
        robots = client.get("/robots.txt")
        assert robots.status_code == 200
        assert "text/plain" in robots.headers.get("content-type", "")
        assert "User-agent: *" in robots.text
        assert "Allow: /" in robots.text
        assert "Disallow: /api/" in robots.text
        assert "https://gharline.onrender.com/sitemap.xml" in robots.text
        _assert_base_security_headers(robots.headers)

        sitemap = client.get("/sitemap.xml")
        assert sitemap.status_code == 200
        content_type = sitemap.headers.get("content-type", "")
        assert "xml" in content_type
        root = ET.fromstring(sitemap.text)
        ns = {"sm": "http://www.sitemaps.org/schemas/sitemap/0.9"}
        locs = {el.text for el in root.findall("sm:url/sm:loc", ns)}
        assert locs == {
            "https://gharline.onrender.com/",
            "https://gharline.onrender.com/privacy",
            "https://gharline.onrender.com/terms",
        }
        _assert_base_security_headers(sitemap.headers)


@pytest.mark.parametrize(
    "path",
    ["/", "/privacy", "/terms", "/unknown-route", "/some/nested/unknown"],
)
def test_spa_fallback_serves_index_html(dist_dir: Path, path: str) -> None:
    with TestClient(main_module.app, base_url="http://testserver") as client:
        res = client.get(path)
        assert res.status_code == 200
        assert "text/html" in res.headers.get("content-type", "")
        assert res.text == INDEX_HTML
        _assert_base_security_headers(res.headers)


@pytest.mark.parametrize("path", ["/api", "/api/", "/api/unknown", "/api/nested/missing"])
def test_api_unknown_returns_json_404(dist_dir: Path, path: str) -> None:
    with TestClient(main_module.app, base_url="http://testserver") as client:
        res = client.get(path)
        assert res.status_code == 404
        assert "application/json" in res.headers.get("content-type", "")
        assert res.json() == {"detail": "API endpoint not found."}
        _assert_base_security_headers(res.headers)
