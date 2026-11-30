"""Local Git access. Reads never check out; writes use a temporary worktree so the
user's working tree is never touched (D-05)."""
from __future__ import annotations

import os
import re
import shutil
import subprocess
import tempfile
from collections import Counter
from pathlib import Path, PurePosixPath

_REF_RE = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._/@+-]*$")
SKIP_DIRS = {"node_modules", ".venv", "venv", "dist", "build", ".git", "__pycache__", ".next", "target", "vendor"}


class GitError(RuntimeError):
    pass


def safe_ref(ref: str) -> str:
    if not _REF_RE.match(ref) or ".." in ref:
        raise GitError(f"unsafe ref {ref!r}")
    return ref


def safe_relpath(path: str) -> str:
    p = PurePosixPath(path.replace("\\", "/"))
    if p.is_absolute() or ".." in p.parts or not p.parts or re.match(r"^[A-Za-z]:", path):
        raise GitError(f"unsafe path {path!r}")
    return str(p)


class LocalGit:
    def __init__(self, repo: str | Path):
        self.repo = Path(repo)

    def _run(
        self, *args: str, cwd: Path | None = None, check: bool = True, stdin: bytes | None = None,
        env: dict[str, str] | None = None,
    ) -> subprocess.CompletedProcess[bytes]:
        proc = subprocess.run(
            ["git", "-c", "core.quotepath=false", *args],
            cwd=cwd or self.repo, capture_output=True, check=False, input=stdin,
            env={**os.environ, **env} if env else None,
        )
        if check and proc.returncode != 0:
            raise GitError(f"git {' '.join(args[:3])} failed: {proc.stderr.decode('utf-8', 'replace').strip()}")
        return proc

    def _text(self, *args: str, cwd: Path | None = None) -> str:
        return self._run(*args, cwd=cwd).stdout.decode("utf-8", "replace")

    def merge_text(self, base: str, current: str, other: str) -> tuple[str, int]:
        """3-way merge of `other` onto `current` from common `base`; returns (text, conflict count).

        Works on temporary files outside the repository so no objects are written into it.
        """
        with tempfile.TemporaryDirectory(prefix="prodox-merge-") as tmp:
            names = ("current", "base", "other")
            for name, text in zip(names, (current, base, other)):
                (Path(tmp) / name).write_bytes(text.encode("utf-8"))
            proc = self._run("merge-file", "-p", *names, cwd=Path(tmp), check=False)
        if proc.returncode < 0 or proc.returncode > 127:
            raise GitError(f"git merge-file failed: {proc.stderr.decode('utf-8', 'replace').strip()}")
        return proc.stdout.decode("utf-8"), proc.returncode

    def exists(self) -> bool:
        return self.repo.is_dir() and self._run("rev-parse", "--git-dir", check=False).returncode == 0

    def rev_parse(self, ref: str) -> str | None:
        try:
            ref = safe_ref(ref)
        except GitError:
            return None
        proc = self._run("rev-parse", "--verify", "--quiet", ref + "^{commit}", check=False)
        return proc.stdout.decode().strip() or None if proc.returncode == 0 else None

    def branches(self) -> list[str]:
        out = self._text("for-each-ref", "--format=%(refname:short)", "refs/heads")
        return [b for b in out.splitlines() if b]

    def default_branch(self) -> str:
        return self._text("symbolic-ref", "--short", "HEAD").strip()

    def push_branch(self, branch: str, env: dict[str, str] | None = None) -> None:
        b = safe_ref(branch)
        self._run("push", "origin", f"refs/heads/{b}:refs/heads/{b}", env=env)

    def fetch_branch(self, branch: str, env: dict[str, str] | None = None) -> None:
        b = safe_ref(branch)
        self._run("fetch", "origin", f"+refs/heads/{b}:refs/heads/{b}", env=env)

    def ls_tree(self, ref: str, prefix: str = "") -> list[str]:
        args = ["ls-tree", "-r", "--name-only", "-z", safe_ref(ref)]
        if prefix:
            args += ["--", safe_relpath(prefix)]
        return [p for p in self._text(*args).split("\0") if p]

    def show(self, ref: str, path: str) -> str | None:
        proc = self._run("show", f"{safe_ref(ref)}:{safe_relpath(path)}", check=False)
        return proc.stdout.decode("utf-8", "replace") if proc.returncode == 0 else None

    def read_files(self, ref: str, paths: list[str], max_bytes: int = 500_000) -> dict[str, str]:
        """Bulk read via one `cat-file --batch` process; oversized or missing blobs are skipped."""
        ref = safe_ref(ref)
        wanted = [safe_relpath(p) for p in paths if "\n" not in p]
        proc = self._run("cat-file", "--batch", stdin="".join(f"{ref}:{p}\n" for p in wanted).encode("utf-8"))
        data, pos, out = proc.stdout, 0, {}
        for rel in wanted:
            end = data.index(b"\n", pos)
            header = data[pos:end].split()
            pos = end + 1
            if len(header) == 3 and header[1] == b"blob":
                size = int(header[2])
                if size <= max_bytes:
                    out[rel] = data[pos:pos + size].decode("utf-8", "replace")
                pos += size + 1
        return out

    def diff_names(self, base: str, head: str) -> list[str]:
        out = self._text("diff", "--name-only", "-z", safe_ref(base), safe_ref(head))
        return [p for p in out.split("\0") if p]

    def churn(self, ref: str) -> Counter[str]:
        out = self._text("log", "--name-only", "--format=", safe_ref(ref))
        return Counter(line for line in out.splitlines() if line)

    def commit_files(
        self, base: str, new_branch: str, files: dict[str, str], author_name: str, author_email: str,
        subject: str, trailers: dict[str, str],
    ) -> str:
        """Commit `files` on `new_branch` (created from `base`) in a throwaway worktree."""
        safe_ref(base)
        safe_ref(new_branch)
        rels = {safe_relpath(p): c for p, c in files.items()}
        tmp = Path(tempfile.mkdtemp(prefix="prodox-wt-"))
        created = committed = False
        try:
            self._run("worktree", "add", str(tmp), "-b", new_branch, base)
            created = True
            root = tmp.resolve()
            for rel, content in rels.items():
                target = tmp / rel
                if not target.resolve().is_relative_to(root):  # e.g. a committed symlink `docs` -> outside the repo
                    raise GitError(f"refusing to write {rel!r}: it resolves outside the repository")
                try:
                    target.parent.mkdir(parents=True, exist_ok=True)
                    target.write_text(content, encoding="utf-8", newline="\n")
                except OSError as exc:
                    raise GitError(f"cannot write {rel!r}: {exc}") from exc
            self._run("add", "--", *rels, cwd=tmp)
            message_trailers = "\n".join(f"{k}: {v}" for k, v in trailers.items() if v)
            self._run(
                "-c", f"user.name={author_name}", "-c", f"user.email={author_email}",
                "commit", "--no-verify", "-m", subject, "-m", message_trailers, cwd=tmp,
            )
            sha = self._text("rev-parse", "HEAD", cwd=tmp).strip()
            committed = True
            return sha
        finally:
            self._run("worktree", "remove", "--force", str(tmp), check=False)
            shutil.rmtree(tmp, ignore_errors=True)
            self._run("worktree", "prune", check=False)
            if created and not committed:  # a half-made branch would make every retry fail with CONFLICT
                self._run("branch", "-D", new_branch, check=False)


def clone_bare(url: str, dest: str | Path, env: dict[str, str] | None = None) -> LocalGit:
    """`git clone --bare url dest`; credentials travel only in `env`, never in argv or the URL."""
    dest = Path(dest)
    dest.parent.mkdir(parents=True, exist_ok=True)
    LocalGit(dest.parent)._run("clone", "--bare", "--", url, str(dest), env=env)
    return LocalGit(dest)


def init_repo(path: str | Path, message: str = "Initial commit", name: str = "Pro-Dox", email: str = "prodox@localhost") -> str:
    """`git init -b main` + commit everything in `path`; returns the commit sha (used by demo, tests and e2e)."""
    git = LocalGit(path)
    git._run("init", "-b", "main")
    git._run("add", "-A")
    git._run("-c", f"user.name={name}", "-c", f"user.email={email}", "commit", "--no-verify", "--allow-empty", "-m", message)
    return git._text("rev-parse", "HEAD").strip()
