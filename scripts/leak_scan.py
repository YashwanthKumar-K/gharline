"""Pre-commit leak scanner for tracked and untracked non-ignored files."""

from __future__ import annotations

import re
import subprocess
import sys
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parent.parent
SELF_REL_PATH = Path(__file__).resolve().relative_to(REPO_ROOT).as_posix()
BLOCKLIST_PATH = REPO_ROOT / "private_eval" / "leak_blocklist.txt"

SECRET_RULES: tuple[tuple[str, re.Pattern[str]], ...] = (
    ("sarvam_api_key", re.compile(r"sk_[A-Za-z0-9_]{8,}")),
)

BUILTIN_RULES: tuple[tuple[str, re.Pattern[str]], ...] = (
    ("windows_user_path", re.compile(r"[Cc]:[\\/]Users[\\/]", re.IGNORECASE)),
    ("posix_user_path", re.compile(r"/Users/")),
    ("gmail_address", re.compile(r"@gmail\.com", re.IGNORECASE)),
    ("sarvam_email", re.compile(r"@sarvam\.ai", re.IGNORECASE)),
    ("fern_docs_url", re.compile(r"buildwithfern\.com", re.IGNORECASE)),
    ("luma_url", re.compile(r"luma\.com", re.IGNORECASE)),
    ("discord_channel_url", re.compile(r"discord\.com/channels", re.IGNORECASE)),
    ("unrelated_project_recona", re.compile(r"\bRecona\b", re.IGNORECASE)),
    ("unrelated_project_vitspace", re.compile(r"\bVITspace\b", re.IGNORECASE)),
    ("unrelated_project_ffcs_planner", re.compile(r"\bffcs-planner\b", re.IGNORECASE)),
    ("unrelated_project_cerebix", re.compile(r"\bcerebix\b", re.IGNORECASE)),
    ("unrelated_project_experimenting_ai", re.compile(r"\bExperimentingAI\b", re.IGNORECASE)),
    ("unrelated_project_netguard", re.compile(r"\bnetguard\b", re.IGNORECASE)),
    ("unrelated_project_rtos_ollama", re.compile(r"\bRTOS_ollama\b", re.IGNORECASE)),
    ("unrelated_project_cited_science", re.compile(r"\bCitedScience\b", re.IGNORECASE)),
    ("local_gpu_rtx3050", re.compile(r"RTX\s*3050", re.IGNORECASE)),
    ("local_identifier_kadappa", re.compile(r"kadappa", re.IGNORECASE)),
)


def _configure_utf8_stdio() -> None:
    for stream in (sys.stdout, sys.stderr):
        if hasattr(stream, "reconfigure"):
            stream.reconfigure(encoding="utf-8", errors="replace")


def _list_candidate_files() -> list[str]:
    result = subprocess.run(
        ["git", "ls-files", "--cached", "--others", "--exclude-standard"],
        cwd=REPO_ROOT,
        capture_output=True,
        text=True,
        encoding="utf-8",
        check=True,
    )
    seen: set[str] = set()
    files: list[str] = []
    for line in result.stdout.splitlines():
        rel = line.strip().replace("\\", "/")
        if rel and rel not in seen:
            seen.add(rel)
            files.append(rel)
    return files


def _load_blocklist_terms() -> list[str]:
    if not BLOCKLIST_PATH.is_file():
        return []
    terms: list[str] = []
    for raw_line in BLOCKLIST_PATH.read_text(encoding="utf-8", errors="replace").splitlines():
        term = raw_line.strip()
        if term and not term.startswith("#"):
            terms.append(term.lower())
    return terms


def _is_binary(path: Path) -> bool:
    with path.open("rb") as fh:
        sample = fh.read(8192)
    return b"\x00" in sample


def main() -> int:
    _configure_utf8_stdio()

    try:
        candidates = _list_candidate_files()
    except (subprocess.SubprocessError, OSError) as exc:
        print(f"error: failed to list repository files: {exc}", file=sys.stderr)
        return 2

    blocklist_terms = _load_blocklist_terms()
    findings: list[tuple[str, int, str]] = []
    scanned = 0

    for rel_path in candidates:
        full_path = REPO_ROOT / rel_path
        if not full_path.is_file() or _is_binary(full_path):
            continue

        scanned += 1
        rules = SECRET_RULES if rel_path == SELF_REL_PATH else SECRET_RULES + BUILTIN_RULES
        text = full_path.read_text(encoding="utf-8", errors="ignore")

        for line_no, line in enumerate(text.splitlines(), start=1):
            for rule_name, pattern in rules:
                if pattern.search(line):
                    findings.append((rel_path, line_no, rule_name))

            lower_line = line.lower()
            for idx, term in enumerate(blocklist_terms, start=1):
                if term in lower_line:
                    findings.append((rel_path, line_no, f"blocklist_entry_{idx}"))

    if findings:
        for rel_path, line_no, rule_name in findings:
            print(f"{rel_path}:{line_no}: {rule_name}")
        print(
            f"leak_scan: FAILED ({len(findings)} finding(s) across {scanned} file(s))",
            file=sys.stderr,
        )
        return 1

    print(
        f"leak_scan: OK ({scanned} files scanned, "
        f"{len(blocklist_terms)} blocklist entries loaded, 0 findings)"
    )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
