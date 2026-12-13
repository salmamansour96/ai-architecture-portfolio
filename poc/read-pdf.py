"""Read one PDF locally and report text by original physical page."""

import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile


def run(args):
    result = subprocess.run(args, capture_output=True, timeout=25, check=True)
    return result.stdout.decode("utf-8", errors="replace")


def read_pdf(path, renderer, tesseract):
    from pypdf import PdfReader

    reader = PdfReader(path)
    if reader.is_encrypted:
        raise ValueError("Upload an unlocked PDF.")
    if len(reader.pages) > 12:
        raise ValueError("Upload a PDF of up to 12 pages.")

    pages = []
    with tempfile.TemporaryDirectory(prefix="bonod-ocr-") as directory:
        for number, page in enumerate(reader.pages, 1):
            text = (page.extract_text() or "").strip()
            letters = sum(char.isalpha() for char in text)
            if letters >= 20 and "\ufffd" not in text:
                pages.append({"text": text, "source": "text"})
                continue

            prefix = Path(directory) / f"page-{number}"
            run([renderer, "-f", str(number), "-l", str(number), "-r", "250",
                 "-scale-to", "2400", "-png", "-singlefile", path, str(prefix)])
            language = os.getenv("BONOD_OCR_LANG", "ara")
            args = [tesseract, str(prefix.with_suffix(".png")), "stdout", "-l", language, "--psm", "6"]
            if os.getenv("BONOD_TESSDATA"):
                args += ["--tessdata-dir", os.environ["BONOD_TESSDATA"]]
            text = run(args).strip()
            pages.append({"text": text, "source": "ocr"})
    return pages


if __name__ == "__main__":
    try:
        print(json.dumps(read_pdf(*sys.argv[1:])))
    except ModuleNotFoundError:
        sys.exit("Install pypdf in the configured BONOD_PYTHON runtime.")
    except FileNotFoundError as exc:
        sys.exit(f"Missing local PDF/OCR executable: {exc.filename}")
    except subprocess.CalledProcessError as exc:
        if any("tesseract" in str(arg).lower() for arg in exc.cmd[:1]):
            sys.exit("Local OCR failed. Check Tesseract and the configured OCR language data.")
        sys.exit("Could not render the original PDF page for OCR.")
    except subprocess.TimeoutExpired:
        sys.exit("A PDF page took too long to render or recognize.")
    except ValueError as exc:
        sys.exit(str(exc))
    except Exception:
        sys.exit("Could not read this PDF. Check that it opens locally.")
