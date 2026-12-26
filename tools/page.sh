#!/bin/sh
# Puts web/index.html into the program as src/page.blood. With --check, only says whether it is up to date.
set -eu
cd "$(dirname "$0")/.."
make_page() {
  printf '// Made from web/index.html by tools/page.sh. Do not edit.\n\nnamespace bodydouble\n\npub const PAGE: str = r##"'
  cat web/index.html
  printf '"##\n'
}
if [ "${1:-}" = "--check" ]; then make_page | cmp -s - src/page.blood || { echo "run tools/page.sh"; exit 1; }
else make_page > src/page.blood; fi
