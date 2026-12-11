from __future__ import annotations

import hashlib
import io
import json
from pathlib import Path
import sys
import zipfile

import pytest


sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "scripts"))

import model_artifact
from model_artifact import (
    concatenate_parts,
    install_archive,
    install_parts_archive,
    read_part_urls,
    verify_and_stage_archive,
)


MODEL_NAMES = ("det_10g.onnx", "2d106det.onnx", "w600k_r50.onnx")


def _create_split_archive(tmp_path: Path) -> tuple[list[Path], Path, dict[str, dict[str, int | str]]]:
    archive_path = tmp_path / "source.zip"
    expected: dict[str, dict[str, int | str]] = {}
    with zipfile.ZipFile(archive_path, "w", allowZip64=True) as archive:
        for index, filename in enumerate(MODEL_NAMES):
            contents = bytes([index + 1]) * (31 + index)
            info = zipfile.ZipInfo(filename, date_time=(1980, 1, 1, 0, 0, 0))
            info.compress_type = zipfile.ZIP_STORED
            archive.writestr(info, contents)
            expected[filename] = {
                "size_bytes": len(contents),
                "sha256": hashlib.sha256(contents).hexdigest(),
            }

    archive_bytes = archive_path.read_bytes()
    part_paths = []
    for index in range(5):
        start = len(archive_bytes) * index // 5
        end = len(archive_bytes) * (index + 1) // 5
        part_path = tmp_path / f"part{index + 1:02d}"
        part_path.write_bytes(archive_bytes[start:end])
        part_paths.append(part_path)
    return part_paths, archive_path, expected


def _write_manifest(path: Path, expected: dict[str, dict[str, int | str]]) -> None:
    path.write_text(
        json.dumps(
            {
                "models": [
                    {
                        "filename": filename,
                        "size_bytes": record["size_bytes"],
                        "sha256": record["sha256"],
                    }
                    for filename, record in expected.items()
                ]
            }
        ),
        encoding="utf-8",
    )


class _FakeResponse(io.BytesIO):
    def __init__(self, content: bytes, url: str):
        super().__init__(content)
        self.headers = {"Content-Length": str(len(content))}
        self._url = url

    def geturl(self) -> str:
        return self._url


def test_concatenates_five_ordered_parts_and_verifies_archive_contents(tmp_path):
    part_paths, archive_path, expected = _create_split_archive(tmp_path)
    reconstructed_path = tmp_path / "reconstructed.zip"
    staging_dir = tmp_path / "staging"
    staging_dir.mkdir()

    concatenate_parts(part_paths, reconstructed_path, archive_path.stat().st_size)
    verify_and_stage_archive(reconstructed_path, staging_dir, expected, archive_path.stat().st_size)

    assert reconstructed_path.read_bytes() == archive_path.read_bytes()
    assert {path.name for path in staging_dir.iterdir()} == set(MODEL_NAMES)


def test_rejects_missing_part(tmp_path):
    part_paths, archive_path, _ = _create_split_archive(tmp_path)

    with pytest.raises(ValueError, match="exactly 5"):
        concatenate_parts(part_paths[:-1], tmp_path / "reconstructed.zip", archive_path.stat().st_size)


def test_requires_five_https_urls_in_part_order(tmp_path):
    urls_file = tmp_path / "urls.txt"
    urls_file.write_text(
        "".join(f"https://storage.example/part{index:02d}\n" for index in range(1, 6)),
        encoding="utf-8",
    )

    assert len(read_part_urls(urls_file)) == 5

    urls_file.write_text("https://storage.example/only-one\n", encoding="utf-8")
    with pytest.raises(ValueError, match="exactly 5"):
        read_part_urls(urls_file)

    urls_file.write_text(
        "http://storage.example/part\n" + "".join(
            f"https://storage.example/part{index:02d}\n" for index in range(2, 6)
        ),
        encoding="utf-8",
    )
    with pytest.raises(ValueError, match="HTTPS"):
        read_part_urls(urls_file)


def test_multipart_install_downloads_parts_and_installs_models(tmp_path, monkeypatch):
    part_paths, archive_path, expected = _create_split_archive(tmp_path)
    manifest_path = tmp_path / "manifest.json"
    urls_file = tmp_path / "urls.txt"
    destination = tmp_path / "installed"
    _write_manifest(manifest_path, expected)
    urls_file.write_text(
        "".join(f"https://storage.example/part{index:02d}\n" for index in range(1, 6)),
        encoding="utf-8",
    )
    monkeypatch.setattr(model_artifact, "EXPECTED_ARCHIVE_SIZE_BYTES", archive_path.stat().st_size)

    def fake_urlopen(url: str, timeout: int):
        index = int(url[-2:]) - 1
        return _FakeResponse(part_paths[index].read_bytes(), url)

    monkeypatch.setattr(model_artifact, "urlopen", fake_urlopen)

    install_parts_archive(manifest_path, urls_file, destination)

    assert {
        path.name: hashlib.sha256(path.read_bytes()).hexdigest()
        for path in destination.iterdir()
    } == {filename: record["sha256"] for filename, record in expected.items()}


def test_legacy_single_archive_install_remains_supported(tmp_path, monkeypatch):
    _, archive_path, expected = _create_split_archive(tmp_path)
    manifest_path = tmp_path / "manifest.json"
    url_file = tmp_path / "url.txt"
    destination = tmp_path / "installed"
    _write_manifest(manifest_path, expected)
    url_file.write_text("https://storage.example/archive.zip", encoding="utf-8")

    def fake_urlopen(url: str, timeout: int):
        return _FakeResponse(archive_path.read_bytes(), url)

    monkeypatch.setattr(model_artifact, "urlopen", fake_urlopen)

    install_archive(manifest_path, url_file, destination)

    assert {
        path.name: hashlib.sha256(path.read_bytes()).hexdigest()
        for path in destination.iterdir()
    } == {filename: record["sha256"] for filename, record in expected.items()}


@pytest.mark.parametrize("part_order", ["corrupt", "reversed"])
def test_rejects_corrupted_or_incorrectly_ordered_parts(tmp_path, part_order):
    part_paths, archive_path, expected = _create_split_archive(tmp_path)
    reconstructed_path = tmp_path / "reconstructed.zip"
    staging_dir = tmp_path / "staging"
    staging_dir.mkdir()

    if part_order == "corrupt":
        corrupted_path = tmp_path / "corrupted-part"
        corrupted_contents = bytearray(part_paths[2].read_bytes())
        corrupted_contents[len(corrupted_contents) // 2] ^= 0xFF
        corrupted_path.write_bytes(corrupted_contents)
        part_paths[2] = corrupted_path
    else:
        part_paths.reverse()

    concatenate_parts(part_paths, reconstructed_path, archive_path.stat().st_size)
    with pytest.raises((ValueError, zipfile.BadZipFile)):
        verify_and_stage_archive(reconstructed_path, staging_dir, expected, archive_path.stat().st_size)
