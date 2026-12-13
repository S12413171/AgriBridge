"""Package and install manifest-verified private price-forecast artifacts."""
from __future__ import annotations

import argparse
import hashlib
import json
import os
from pathlib import Path
import tempfile
from urllib.parse import urlsplit
from urllib.request import urlopen
import zipfile

MANIFEST_PATH = Path(__file__).with_name("model_manifest.json")
CHUNK_SIZE = 1024 * 1024
DOWNLOAD_MARGIN_BYTES = 1024 * 1024


def read_manifest(path: Path = MANIFEST_PATH) -> dict[str, object]:
    manifest = json.loads(path.read_text(encoding="utf-8"))
    if not isinstance(manifest, dict) or not isinstance(manifest.get("models"), dict):
        raise ValueError("invalid price-forecast artifact manifest")

    records: dict[str, dict[str, object]] = {}
    for model in manifest["models"].values():
        if not isinstance(model, dict):
            raise ValueError("invalid model artifact manifest entry")
        records[model["artifact"]] = model
    dataset = manifest.get("historical_dataset")
    if not isinstance(dataset, dict):
        raise ValueError("historical dataset manifest entry is missing")
    records[dataset["artifact"]] = dataset

    for name, record in records.items():
        digest = record.get("sha256")
        size = record.get("size_bytes")
        if (
            not isinstance(name, str)
            or Path(name).name != name
            or not isinstance(size, int)
            or size <= 0
            or not isinstance(digest, str)
            or len(digest) != 64
            or any(character not in "0123456789abcdef" for character in digest)
        ):
            raise ValueError("invalid price-forecast artifact manifest entry")
    return records


def hash_file(path: Path) -> tuple[int, str]:
    digest = hashlib.sha256()
    size = 0
    with path.open("rb") as source:
        for chunk in iter(lambda: source.read(CHUNK_SIZE), b""):
            digest.update(chunk)
            size += len(chunk)
    return size, digest.hexdigest()


def verify_file(path: Path, name: str, record: dict[str, object]) -> None:
    if not path.is_file():
        raise FileNotFoundError(f"required artifact is missing: {name}")
    size, digest = hash_file(path)
    if size != record["size_bytes"] or digest != record["sha256"]:
        raise ValueError(f"artifact does not match model_manifest.json: {name}")


def package(
    records: dict[str, dict[str, object]],
    model_dir: Path,
    historical_path: Path,
    output_path: Path,
) -> None:
    output_path.parent.mkdir(parents=True, exist_ok=True)
    dataset_name = next(name for name in records if name.endswith(".parquet"))
    sources = {name: model_dir / name for name in records if name != dataset_name}
    sources[dataset_name] = historical_path
    with tempfile.NamedTemporaryFile(
        dir=output_path.parent, prefix=f".{output_path.name}.", suffix=".tmp", delete=False
    ) as temporary:
        temporary_path = Path(temporary.name)

    try:
        with zipfile.ZipFile(temporary_path, "w", allowZip64=True) as archive:
            for name in sorted(records):
                verify_file(sources[name], name, records[name])
                info = zipfile.ZipInfo(name, date_time=(1980, 1, 1, 0, 0, 0))
                info.compress_type = zipfile.ZIP_STORED
                info.external_attr = 0o100644 << 16
                with sources[name].open("rb") as source, archive.open(info, "w") as target:
                    for chunk in iter(lambda: source.read(CHUNK_SIZE), b""):
                        target.write(chunk)
        os.replace(temporary_path, output_path)
    finally:
        temporary_path.unlink(missing_ok=True)


def _copy_and_hash(source, destination, maximum_bytes: int | None = None) -> tuple[int, str]:
    size = 0
    digest = hashlib.sha256()
    while True:
        chunk = source.read(CHUNK_SIZE)
        if not chunk:
            break
        size += len(chunk)
        if maximum_bytes is not None and size > maximum_bytes:
            raise ValueError("artifact archive exceeds its size limit")
        destination.write(chunk)
        digest.update(chunk)
    return size, digest.hexdigest()


def install_archive(
    archive_path: Path,
    records: dict[str, dict[str, object]],
    model_dir: Path,
    historical_path: Path,
) -> None:
    dataset_name = next(name for name in records if name.endswith(".parquet"))
    destinations = {name: model_dir / name for name in records if name != dataset_name}
    destinations[dataset_name] = historical_path

    with tempfile.TemporaryDirectory(prefix="price-forecast-artifacts-") as directory:
        staging = Path(directory)
        try:
            with zipfile.ZipFile(archive_path) as archive:
                entries = archive.infolist()
                if (
                    len(entries) != len(records)
                    or {entry.filename for entry in entries} != set(records)
                    or any(
                        Path(entry.filename).name != entry.filename
                        or entry.is_dir()
                        or entry.compress_type != zipfile.ZIP_STORED
                        or entry.flag_bits & 0x1
                        for entry in entries
                    )
                ):
                    raise ValueError("artifact archive entries do not match the manifest")

                for entry in entries:
                    record = records[entry.filename]
                    if entry.file_size != record["size_bytes"]:
                        raise ValueError(f"artifact size does not match manifest: {entry.filename}")
                    staged_path = staging / entry.filename
                    with archive.open(entry) as source, staged_path.open("xb") as target:
                        size, digest = _copy_and_hash(source, target)
                    if size != record["size_bytes"] or digest != record["sha256"]:
                        raise ValueError(f"artifact does not match model_manifest.json: {entry.filename}")
        except zipfile.BadZipFile as error:
            raise ValueError("forecast artifact is not a valid ZIP archive") from error

        for name, target in destinations.items():
            target.parent.mkdir(parents=True, exist_ok=True)
            os.replace(staging / name, target)


def download_archive(url_file: Path, archive_path: Path, maximum_bytes: int) -> None:
    urls = [line.strip() for line in url_file.read_text(encoding="utf-8").splitlines() if line.strip()]
    if len(urls) != 1:
        raise ValueError("artifact URL secret file must contain exactly one HTTPS URL")
    url = urls[0]
    parsed = urlsplit(url)
    if parsed.scheme != "https" or not parsed.netloc or parsed.username or parsed.password:
        raise ValueError("artifact URL must use HTTPS and cannot embed credentials")

    try:
        with urlopen(url, timeout=120) as response:
            final_url = urlsplit(response.geturl())
            if final_url.scheme != "https" or not final_url.netloc:
                raise ValueError("artifact download redirected away from HTTPS")
            content_length = response.headers.get("Content-Length")
            if content_length and int(content_length) > maximum_bytes:
                raise ValueError("artifact archive exceeds its size limit")
            with archive_path.open("wb") as target:
                size, _ = _copy_and_hash(response, target, maximum_bytes)
    except (OSError, TimeoutError, ValueError) as error:
        if isinstance(error, ValueError) and str(error).startswith("artifact"):
            raise
        raise RuntimeError("artifact download failed; refresh the Render secret file") from None

    if size > maximum_bytes:
        raise ValueError("artifact archive exceeds its size limit")


def read_model_records() -> dict[str, dict[str, object]]:
    manifest = json.loads(MANIFEST_PATH.read_text(encoding="utf-8"))
    if not isinstance(manifest, dict) or not isinstance(manifest.get("models"), dict):
        raise ValueError("invalid price-forecast artifact manifest")
    records: dict[str, dict[str, object]] = {}
    for model in manifest["models"].values():
        if not isinstance(model, dict):
            raise ValueError("invalid model artifact manifest entry")
        name = model.get("artifact")
        digest = model.get("sha256")
        size = model.get("size_bytes")
        if (
            not isinstance(name, str)
            or Path(name).name != name
            or not isinstance(size, int)
            or size <= 0
            or not isinstance(digest, str)
            or len(digest) != 64
            or any(character not in "0123456789abcdef" for character in digest)
        ):
            raise ValueError("invalid price-forecast artifact manifest entry")
        records[name] = model
    return records


def package_models(records: dict[str, dict[str, object]], model_dir: Path, output_path: Path) -> None:
    output_path.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.NamedTemporaryFile(
        dir=output_path.parent, prefix=f".{output_path.name}.", suffix=".tmp", delete=False
    ) as temporary:
        temporary_path = Path(temporary.name)
    try:
        with zipfile.ZipFile(temporary_path, "w", allowZip64=True) as archive:
            for name in sorted(records):
                verify_file(model_dir / name, name, records[name])
                info = zipfile.ZipInfo(name, date_time=(1980, 1, 1, 0, 0, 0))
                info.compress_type = zipfile.ZIP_STORED
                info.external_attr = 0o100644 << 16
                with (model_dir / name).open("rb") as source, archive.open(info, "w") as target:
                    for chunk in iter(lambda: source.read(CHUNK_SIZE), b""):
                        target.write(chunk)
        os.replace(temporary_path, output_path)
    finally:
        temporary_path.unlink(missing_ok=True)


def install_model_archive(archive_path: Path, records: dict[str, dict[str, object]], model_dir: Path) -> None:
    with tempfile.TemporaryDirectory(prefix="price-forecast-models-") as directory:
        staging = Path(directory)
        try:
            with zipfile.ZipFile(archive_path) as archive:
                entries = archive.infolist()
                if (
                    len(entries) != len(records)
                    or {entry.filename for entry in entries} != set(records)
                    or any(
                        Path(entry.filename).name != entry.filename
                        or entry.is_dir()
                        or entry.compress_type != zipfile.ZIP_STORED
                        or entry.flag_bits & 0x1
                        for entry in entries
                    )
                ):
                    raise ValueError("model archive entries do not match the manifest")
                for entry in entries:
                    record = records[entry.filename]
                    if entry.file_size != record["size_bytes"]:
                        raise ValueError(f"model size does not match manifest: {entry.filename}")
                    staged_path = staging / entry.filename
                    with archive.open(entry) as source, staged_path.open("xb") as target:
                        size, digest = _copy_and_hash(source, target)
                    if size != record["size_bytes"] or digest != record["sha256"]:
                        raise ValueError(f"model does not match model_manifest.json: {entry.filename}")
        except zipfile.BadZipFile as error:
            raise ValueError("forecast model archive is not a valid ZIP archive") from error

        model_dir.mkdir(parents=True, exist_ok=True)
        for name in records:
            os.replace(staging / name, model_dir / name)


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    commands = parser.add_subparsers(dest="command", required=True)
    package_parser = commands.add_parser("package")
    package_parser.add_argument("--model-dir", type=Path, required=True)
    package_parser.add_argument("--historical-path", type=Path, required=True)
    package_parser.add_argument("--output", type=Path, required=True)
    install_parser = commands.add_parser("install")
    install_parser.add_argument("--url-file", type=Path, required=True)
    install_parser.add_argument("--model-dir", type=Path, required=True)
    install_parser.add_argument("--historical-path", type=Path, required=True)
    package_models_parser = commands.add_parser("package-models")
    package_models_parser.add_argument("--model-dir", type=Path, required=True)
    package_models_parser.add_argument("--output", type=Path, required=True)
    install_models_parser = commands.add_parser("install-models")
    install_models_parser.add_argument("--url-file", type=Path, required=True)
    install_models_parser.add_argument("--model-dir", type=Path, required=True)
    args = parser.parse_args()

    try:
        if args.command == "package":
            records = read_manifest()
            package(records, args.model_dir, args.historical_path, args.output)
            print("Created manifest-verified price-forecast artifact bundle.")
        elif args.command == "install":
            records = read_manifest()
            maximum_bytes = sum(int(record["size_bytes"]) for record in records.values()) + DOWNLOAD_MARGIN_BYTES
            with tempfile.TemporaryDirectory(prefix="price-forecast-download-") as directory:
                archive_path = Path(directory) / "forecast-artifacts.zip"
                download_archive(args.url_file, archive_path, maximum_bytes)
                install_archive(archive_path, records, args.model_dir, args.historical_path)
            print("Installed manifest-verified price-forecast artifacts.")
        elif args.command == "package-models":
            records = read_model_records()
            package_models(records, args.model_dir, args.output)
            print("Created manifest-verified model-only forecast artifact bundle.")
        else:
            records = read_model_records()
            maximum_bytes = sum(int(record["size_bytes"]) for record in records.values()) + DOWNLOAD_MARGIN_BYTES
            with tempfile.TemporaryDirectory(prefix="price-forecast-model-download-") as directory:
                archive_path = Path(directory) / "forecast-models.zip"
                download_archive(args.url_file, archive_path, maximum_bytes)
                install_model_archive(archive_path, records, args.model_dir)
            print("Installed manifest-verified model-only forecast artifacts.")
    except (OSError, RuntimeError, ValueError, KeyError, json.JSONDecodeError, zipfile.BadZipFile) as error:
        parser.exit(2, f"artifact_bundle.py: error: {error}\n")


if __name__ == "__main__":
    main()
