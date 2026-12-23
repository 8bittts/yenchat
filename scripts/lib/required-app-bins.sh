#!/bin/bash
# Shared required bundled binary inventory for YEN.app Resources/bin/.
# Keep this list aligned with _docs/04-security.md bundled binary inventory.

set_required_app_bins() {
    REQUIRED_APP_BINS=(
        "yazi"
        "zmx"
        "yen-zstd"
        "yen-vidthumb"
        "yen-pdfthumb"
        "yen-svgthumb"
    )
}
