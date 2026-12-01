"""Generate the approved CLIENT launcher assets from the supplied archive PNG."""
import hashlib
from pathlib import Path
import sys

from PIL import Image

EXPECTED = "df9ea284ef0d5ae4906ae8fe37fab15f5e388517b0b32dec80ecd9313e06fce2"
DENSITIES = {"mdpi": 48, "hdpi": 72, "xhdpi": 96, "xxhdpi": 144, "xxxhdpi": 192}


def generate(source, target):
    if hashlib.sha256(source.read_bytes()).hexdigest() != EXPECTED:
        raise ValueError("Unexpected CLIENT launcher original")
    with Image.open(source) as incoming:
        if incoming.size != (1536, 1536):
            raise ValueError("Unexpected launcher image size")
        image = incoming.convert("RGB")

    for density, size in DENSITIES.items():
        folder = target / ("mipmap-" + density)
        folder.mkdir(parents=True, exist_ok=True)
        image.resize((size, size), Image.Resampling.LANCZOS).save(
            folder / "ic_launcher_client.png"
        )

    # Keep the entire square inside the adaptive mask's central 66 dp circle.
    canvas = Image.new("RGBA", (432, 432))
    inner_size = 184
    left = (432 - inner_size) // 2
    canvas.paste(image.resize((inner_size, inner_size), Image.Resampling.LANCZOS),
                 (left, left))
    foreground = target / "drawable-nodpi"
    foreground.mkdir(parents=True, exist_ok=True)
    canvas.save(foreground / "ic_launcher_client_foreground.png")
    folder = target / "mipmap-anydpi-v26"
    folder.mkdir(parents=True, exist_ok=True)
    (folder / "ic_launcher_client.xml").write_text(
        '<adaptive-icon xmlns:android="http://schemas.android.com/apk/res/android">\n'
        '    <background android:drawable="@android:color/black" />\n'
        '    <foreground android:drawable="@drawable/ic_launcher_client_foreground" />\n'
        '</adaptive-icon>\n', encoding="utf-8",
    )


if __name__ == "__main__":
    generate(Path(sys.argv[1]), Path(sys.argv[2]))
