.PHONY: dev test test-race test-web test-scripts web build all visual e2e clean

# Makefile recipes are deliberately simple single-line commands so GNU Make (including
# legacy 3.81 on Windows) works identically on Windows, Linux amd64 and Linux arm64.
# All OS/arch detection, env vars and process management live in scripts/*.mjs.

dev:
	node scripts/dev.mjs

test:
	node scripts/test-go.mjs

test-race:
	node scripts/test-go.mjs --force-race

test-web:
	node scripts/test-web.mjs

test-scripts:
	node scripts/verify-scripts.mjs

web:
	node scripts/build-web.mjs

build:
	node scripts/build-go.mjs

# Sequential recipe lines guarantee test -> web -> build ordering (fresh go:embed of dist/).
all:
	node scripts/test-go.mjs
	node scripts/build-web.mjs
	node scripts/build-go.mjs

visual:
	node scripts/visual-chrome84.mjs

e2e:
	node scripts/e2e-chrome84.mjs

clean:
	node scripts/clean.mjs
