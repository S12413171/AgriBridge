from __future__ import annotations

import argparse
import hashlib
import json
import os
from pathlib import Path
import tempfile
from urllib.error import URLError
from urllib.parse import urlsplit
from urllib.request import urlopen
import zipfile


ROOT = next(p for p in Path(__file__).resolve().parents if (p / "models" / "buffalo_l" / "model_manifest.json").is_file())
EXPECTED_FILENAMES = {
    "det_10g.onnx",
    "2d106det.onnx",
    "w600k_r50.onnx",
}
DOWNLOAD_CHUNK_BYTES = 1024 * 1024
ARCHIVE_SIZE_MARGIN_BYTES = 1024 * 1024
EXPECTED_PART_COUNT = 5
EXPECTED_ARCHIVE_SIZE_BYTES = 196_338_903


def read_manifest(path: Path) -> dict[str, dict[str, int | str]]:
    manifest = json.loads(path.read_text(encoding="utf-8"))
    if not isinstance(manifest, dict):
        raise ValueError("model manifest must be a JSON object")
    models = manifest.get("models")
    if not isinstance(models, list):
        raise ValueError("model manifest does not contain a models list")

    expected: dict[str, dict[str, int | str]] = {}
    for model in models:
        if not isinstance(model, dict):
            raise ValueError("model manifest contains an invalid model entry")
        filename = model.get("filename")
        size = model.get("size_bytes")
        digest = model.get("sha256")
        if (
            not isinstance(filename, str)
            or Path(filename).name != filename
            or filename not in EXPECTED_FILENAMES
            or not isinstance(size, int)
            or size <= 0
            or not isinstance(digest, str)
            or len(digest) != 64
            or any(character not in "0123456789abcdefABCDEF" for character in digest)
            or filename in expected
        ):
            raise ValueError("model manifest contains an invalid model entry")
        expected[filename] = {"size_bytes": size, "sha256": digest.lower()}

    if set(expected) != EXPECTED_FILENAMES:
        raise ValueError("model manifest does not list the expected Buffalo-L files")
    return expected


def copy_and_hash(source, destination, maximum_bytes: int | None = None) -> tuple[int, str]:
    size = 0
    digest = hashlib.sha256()
    while chunk := source.read(DOWNLOAD_CHUNK_BYTES):
        if maximum_bytes is not None and size + len(chunk) > maximum_bytes:
            raise ValueError("artifact part exceeds the expected size limit")
        destination.write(chunk)
        digest.update(chunk)
        size += len(chunk)
    return size, digest.hexdigest()


def verify_file(path: Path, filename: str, expected: dict[str, int | str]) -> None:
    if not path.is_file():
        raise FileNotFoundError(f"required Buffalo-L file is missing: {filename}")
    with path.open("rb") as source:
        size, digest = copy_and_hash(source, _NullWriter())
    if size != expected["size_bytes"] or digest != expected["sha256"]:
        raise ValueError(f"Buffalo-L file does not match model_manifest.json: {filename}")


class _NullWriter:
    def write(self, _chunk: bytes) -> None:
        return None


def verify_local(manifest_path: Path, model_dir: Path) -> dict[str, dict[str, int | str]]:
    expected = read_manifest(manifest_path)
    for filename, record in expected.items():
        verify_file(model_dir / filename, filename, record)
    return expected


def package_models(manifest_path: Path, model_dir: Path, output_path: Path) -> None:
    expected = read_manifest(manifest_path)
    output_path.parent.mkdir(parents=True, exist_ok=True)
    temporary_path: Path | None = None
    try:
        with tempfile.NamedTemporaryFile(
            dir=output_path.parent,
            prefix=f".{output_path.name}.",
            suffix=".tmp",
            delete=False,
        ) as temporary:
            temporary_path = Path(temporary.name)

        with zipfile.ZipFile(temporary_path, "w", allowZip64=True) as archive:
            for filename in sorted(expected):
                info = zipfile.ZipInfo(filename, date_time=(1980, 1, 1, 0, 0, 0))
                info.compress_type = zipfile.ZIP_STORED
                info.external_attr = 0o100644 << 16
                with (model_dir / filename).open("rb") as source:
                    with archive.open(info, "w") as target:
                        size, digest = copy_and_hash(source, target)
                record = expected[filename]
                if size != record["size_bytes"] or digest != record["sha256"]:
                    raise ValueError(f"Buffalo-L file does not match model_manifest.json: {filename}")

        os.replace(temporary_path, output_path)
        temporary_path = None
    finally:
        if temporary_path is not None:
            temporary_path.unlink(missing_ok=True)


def download_archive(url_file: Path, archive_path: Path, maximum_bytes: int) -> None:
    url = url_file.read_text(encoding="utf-8").strip()
    parsed_url = urlsplit(url)
    if parsed_url.scheme != "https" or not parsed_url.netloc or parsed_url.username or parsed_url.password:
        raise ValueError("artifact URL must be an HTTPS URL without embedded credentials")

    try:
        with urlopen(url, timeout=120) as response:
            final_url = urlsplit(response.geturl())
            if final_url.scheme != "https" or not final_url.netloc:
                raise ValueError("artifact download redirected away from HTTPS")
            content_length = response.headers.get("Content-Length")
            if content_length and int(content_length) > maximum_bytes:
                raise ValueError("artifact archive exceeds the expected size limit")
            with archive_path.open("wb") as target:
                size, _ = copy_and_hash(response, target)
    except (URLError, OSError, TimeoutError, ValueError) as error:
        if isinstance(error, ValueError) and str(error).startswith("artifact"):
            raise
        raise RuntimeError("Buffalo-L artifact download failed; check the Render build secret URL") from None

    if size > maximum_bytes:
        raise ValueError("artifact archive exceeds the expected size limit")


def read_part_urls(url_file: Path) -> list[str]:
    urls = url_file.read_text(encoding="utf-8").splitlines()
    if len(urls) != EXPECTED_PART_COUNT or any(not url.strip() for url in urls):
        raise ValueError(f"multipart URL file must contain exactly {EXPECTED_PART_COUNT} ordered HTTPS URLs")

    for url in urls:
        parsed_url = urlsplit(url.strip())
        if (
            parsed_url.scheme != "https"
            or not parsed_url.netloc
            or parsed_url.username
            or parsed_url.password
        ):
            raise ValueError("each multipart artifact URL must be HTTPS without embedded credentials")
    return [url.strip() for url in urls]


def download_part(url: str, archive_path: Path, maximum_bytes: int) -> int:
    try:
        with urlopen(url, timeout=120) as response:
            final_url = urlsplit(response.geturl())
            if final_url.scheme != "https" or not final_url.netloc:
                raise ValueError("artifact part download redirected away from HTTPS")
            content_length = response.headers.get("Content-Length")
            if content_length and int(content_length) > maximum_bytes:
                raise ValueError("artifact part exceeds the expected size limit")
            with archive_path.open("ab") as target:
                size, _ = copy_and_hash(response, target, maximum_bytes)
    except (URLError, OSError, TimeoutError, ValueError) as error:
        if isinstance(error, ValueError) and str(error).startswith("artifact"):
            raise
        raise RuntimeError("Buffalo-L artifact part download failed; refresh the Render build secret URLs") from None

    return size


def concatenate_parts(part_paths: list[Path], archive_path: Path, expected_size: int) -> None:
    if len(part_paths) != EXPECTED_PART_COUNT:
        raise ValueError(f"multipart artifact must contain exactly {EXPECTED_PART_COUNT} ordered parts")

    total_size = 0
    with archive_path.open("wb") as archive:
        for part_path in part_paths:
            with part_path.open("rb") as part:
                size, _ = copy_and_hash(part, archive)
            total_size += size
            if total_size > expected_size:
                raise ValueError("reconstructed Buffalo-L archive exceeds the expected size")

    if total_size != expected_size:
        raise ValueError("reconstructed Buffalo-L archive does not match the expected size")


def verify_and_stage_archive(
    archive_path: Path,
    staging_dir: Path,
    expected: dict[str, dict[str, int | str]],
    expected_archive_size: int | None = None,
) -> None:
    if expected_archive_size is not None and archive_path.stat().st_size != expected_archive_size:
        raise ValueError("reconstructed Buffalo-L archive does not match the expected size")

    try:
        with zipfile.ZipFile(archive_path) as archive:
            entries = archive.infolist()
            if len(entries) != len(expected) or {entry.filename for entry in entries} != set(expected):
                raise ValueError("artifact archive must contain exactly the manifest-listed models")

            for entry in entries:
                record = expected[entry.filename]
                if (
                    entry.file_size != record["size_bytes"]
                    or entry.compress_type != zipfile.ZIP_STORED
                    or entry.flag_bits & 0x1
                ):
                    raise ValueError(f"artifact entry has unexpected metadata: {entry.filename}")

                staged_path = staging_dir / entry.filename
                with archive.open(entry) as source, staged_path.open("xb") as target:
                    size, digest = copy_and_hash(source, target)
                if size != record["size_bytes"] or digest != record["sha256"]:
                    raise ValueError(
                        f"downloaded model does not match model_manifest.json: {entry.filename}"
                    )
    except zipfile.BadZipFile as error:
        raise ValueError("downloaded Buffalo-L artifact is not a valid ZIP archive") from error


def install_archive(
    manifest_path: Path,
    url_file: Path,
    destination: Path,
) -> None:
    expected = read_manifest(manifest_path)
    maximum_bytes = sum(int(record["size_bytes"]) for record in expected.values()) + ARCHIVE_SIZE_MARGIN_BYTES
    destination.parent.mkdir(parents=True, exist_ok=True)

    with tempfile.TemporaryDirectory(prefix="face-auth-models-", dir=destination.parent) as temporary_dir:
        temporary_root = Path(temporary_dir)
        archive_path = temporary_root / "buffalo_l_models.zip"
        staging_dir = temporary_root / "models"
        staging_dir.mkdir()
        download_archive(url_file, archive_path, maximum_bytes)
        verify_and_stage_archive(archive_path, staging_dir, expected)

        destination.mkdir(parents=True, exist_ok=True)
        for filename in expected:
            os.replace(staging_dir / filename, destination / filename)


def install_parts_archive(
    manifest_path: Path,
    urls_file: Path,
    destination: Path,
) -> None:
    expected = read_manifest(manifest_path)
    destination.parent.mkdir(parents=True, exist_ok=True)

    with tempfile.TemporaryDirectory(prefix="face-auth-models-", dir=destination.parent) as temporary_dir:
        temporary_root = Path(temporary_dir)
        urls = read_part_urls(urls_file)
        archive_path = temporary_root / "buffalo_l_models.zip"
        archive_path.touch()
        total_size = 0
        for url in urls:
            total_size += download_part(url, archive_path, EXPECTED_ARCHIVE_SIZE_BYTES - total_size)
        if total_size != EXPECTED_ARCHIVE_SIZE_BYTES:
            raise ValueError("reconstructed Buffalo-L archive does not match the expected size")

        staging_dir = temporary_root / "models"
        staging_dir.mkdir()
        verify_and_stage_archive(
            archive_path,
            staging_dir,
            expected,
            expected_archive_size=EXPECTED_ARCHIVE_SIZE_BYTES,
        )

        destination.mkdir(parents=True, exist_ok=True)
        for filename in expected:
            os.replace(staging_dir / filename, destination / filename)


def main() -> None:
    parser = argparse.ArgumentParser(description="Package or install manifest-verified Buffalo-L models.")
    commands = parser.add_subparsers(dest="command", required=True)

    verify_parser = commands.add_parser("verify-local")
    verify_parser.add_argument("--manifest", type=Path, default=ROOT / "models/buffalo_l/model_manifest.json")
    verify_parser.add_argument("--model-dir", type=Path, default=ROOT / "models/buffalo_l")

    package_parser = commands.add_parser("package")
    package_parser.add_argument("--manifest", type=Path, default=ROOT / "models/buffalo_l/model_manifest.json")
    package_parser.add_argument("--model-dir", type=Path, default=ROOT / "models/buffalo_l")
    package_parser.add_argument("--output", type=Path, required=True)

    install_parser = commands.add_parser("install")
    install_parser.add_argument("--manifest", type=Path, required=True)
    url_group = install_parser.add_mutually_exclusive_group(required=True)
    url_group.add_argument("--url-file", type=Path)
    url_group.add_argument("--parts-url-file", type=Path)
    install_parser.add_argument("--destination", type=Path, required=True)

    args = parser.parse_args()
    try:
        if args.command == "verify-local":
            records = verify_local(args.manifest, args.model_dir)
            print(f"Verified {len(records)} Buffalo-L model files against {args.manifest}.")
        elif args.command == "package":
            package_models(args.manifest, args.model_dir, args.output)
            print(f"Created verified Buffalo-L model archive: {args.output}")
        elif args.parts_url_file is not None:
            install_parts_archive(args.manifest, args.parts_url_file, args.destination)
            print(f"Installed manifest-verified Buffalo-L models into {args.destination}.")
        else:
            install_archive(args.manifest, args.url_file, args.destination)
            print(f"Installed manifest-verified Buffalo-L models into {args.destination}.")
    except (OSError, RuntimeError, ValueError, json.JSONDecodeError) as error:
        parser.exit(2, f"model_artifact.py: error: {error}\n")


if __name__ == "__main__":
    main()
