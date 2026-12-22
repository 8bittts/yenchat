#!/bin/bash
# Sourced by finalize-build.sh; shares its working directory, state, and traps.

# ============================================================================
# APPCAST
# ============================================================================

echo "  Generating appcast..."
# Its warnings say why a release ships without deltas.
if ! "$SCRIPT_DIR/generate-appcast.sh" --release-dir "$RELEASE_DIR"; then
    echo "  ERROR: Appcast generation failed"
    exit 1
fi
echo "    Appcast generated"
echo ""
