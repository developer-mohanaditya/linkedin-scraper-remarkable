#!/usr/bin/env bash

# Ensure Puppeteer browser is installed
npx puppeteer install

# Optionally handle cache copying logic if needed
# For example:
# cp -R node_modules/puppeteer/.local-chromium $PUPPETEER_CACHE_DIR || true
