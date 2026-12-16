#!/usr/bin/env python3
"""Hasilkan docker-compose.prod.yml dari deploy/compose.template.yml dengan menanam skrip deploy/*.sh."""
import pathlib, sys, textwrap

root = pathlib.Path(__file__).resolve().parent.parent
scripts = {
    "backup-loop": "backup-loop.sh",
    "backup": "backup.sh",
    "restore": "restore.sh",
    "restore-entry": "restore-entry.sh",
}
blocks = []
for name, fname in scripts.items():
    body = (root / "deploy" / fname).read_text().rstrip("\n").replace("$", "$$") + "\n"  # compose menginterpolasi "$"
    blocks.append(f"  {name}:\n    content: |\n" + textwrap.indent(body, " " * 6))
out = (root / "deploy/compose.template.yml").read_text().replace("@CONFIGS@\n", "".join(blocks))
target = pathlib.Path(sys.argv[1]) if len(sys.argv) > 1 else root / "docker-compose.prod.yml"
target.write_text(out)
