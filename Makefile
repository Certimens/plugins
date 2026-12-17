# Certimens — measurement agents.
#
# Five standalone projects under one roof: each declares its tooling and carries its linters,
# its tests, its build and its publication. This Makefile walks through them, and checks in
# addition what none of them can see: what binds them together (`check`). The root has neither
# tooling nor dependencies of its own, and the CI calls nothing but these targets.
#
#   make install        installs each project's tooling (once)
#   make update         raises each project's pinned versions (then run `make` again)
#   make                lint, test, then the coherence of the five
#   make lint           each agent's linters
#   make test           each agent's tests
#   make build          each agent builds its package into <agent>/dist/
#   make build RELEASE=v1.4.2    same, version imposed by the tag (release)
#   make check          what binds the five: constants, metrics, names, engine, shared links
#   make check-selftest  proves `check` still sees: breaks a copy of the tree, one thing at a time
#   make lint-workflows  actionlint and zizmor on .github/ (two binaries to have, see below)
#   make site           the documentation site published at certimens.fr/plugins/
#   make test-host      each agent in its real host, in a container (outside `make`, not outside CI)
#   make test-host-clean  throws away the images and the downloaded hosts
#   make clean          erases the dist/ folders and the tooling each agent installed
#
# The same targets exist agent by agent: make -C browser lint, make -C word build…
# Each agent's Makefile describes at the top what else it can do — publishing included.
#
# `test-host` is the only walk-through that is not part of `make`: it starts three of the five
# agents in their real host (a real Chromium, a real VS Code, a real LibreOffice), each in a
# throwaway container. It needs Docker, it downloads and it takes minutes, where `make` must
# stay instant and offline — hence its place beside it rather than inside. The CI, for its part,
# runs it agent by agent, each behind its own unit tests: the repository is public and its
# runner minutes are not counted, whereas "remembering before every tag" is exactly what gets
# lost.
#
# In the three JavaScript agents the commands are **declared in package.json** and their
# Makefile only calls them: `npm run` inside an agent's folder lists everything it can do, and
# `npm run lint`, `npm test`, `npm run build` work without make. The Makefile gives all five —
# including the Python one and the Kotlin one, which have no npm — the same targets.

# `check` is the only target in this file that is not a plain walk-through, and it is so for a
# reason: what it verifies — one measurement rule, implemented five times — belongs to no agent,
# and no agent can see the four others. The script is standard-library Python: the root still
# has neither tooling to install nor dependencies.
AGENTS := browser word libreoffice vscode jetbrains

# The three agents whose host can start in a container. The Word add-in is not among them, and
# will not be: Office.js only runs inside Word, of which there is no headless version. Checking
# it is entirely manual (word/TESTING.md).
HOST_AGENTS := browser libreoffice vscode

# Picked up by the sub-makes: the tag gives the version, never a manifest.
export RELEASE

.PHONY: all install update lint test test-host test-host-clean check check-selftest lint-workflows \
	site build clean

all: lint test check

install:
	@for agent in $(AGENTS); do $(MAKE) -C $$agent install || exit 1; done

# Each agent raises its own versions, with its own tool — npm for the three in JavaScript, pip
# for the one in Python; the Kotlin one says where its pins are, and Dependabot raises them. Versions are **exact** everywhere: they say what has been verified, not
# what will be installed, and raising them is therefore a deliberate command.
#
# No runtime dependency is involved: the five agents have none. What moves here is the tooling,
# and `make` is what says whether the raise passes.
update:
	@for agent in $(AGENTS); do $(MAKE) -C $$agent update || exit 1; done
	@echo
	@echo "Versions raised. Run 'make': an unverified version is just that."

lint:
	@for agent in $(AGENTS); do $(MAKE) -C $$agent lint || exit 1; done

test:
	@for agent in $(AGENTS); do $(MAKE) -C $$agent test || exit 1; done

# Deliberately outside `all`: Docker, downloads, minutes. A failing agent stops the walk, like
# the other targets — the first host that refuses the agent is the one to look at.
test-host:
	@for agent in $(HOST_AGENTS); do $(MAKE) -C $$agent test-host || exit 1; done
	@echo "The Word add-in has no automatable host: see word/TESTING.md."

test-host-clean:
	@for agent in $(HOST_AGENTS); do $(MAKE) -C $$agent test-host-clean || exit 1; done

check:
	@python3 scripts/check-coherence.py

# What checks the checker. `check` is made of regular expressions read over five code bases, and
# an expression that stops matching does not fail: it finds nothing and agrees. This copies what
# the script reads into a temporary folder, breaks one thing at a time there — a constant, a
# kind of run, a link turned into a copy — and requires `check` to refuse each one by name.
#
# Outside `check` and outside `all`: it runs the script some seventy times, which is seconds where
# `check` is instant, and it only has something to say when the script or the shape of what it
# reads has changed. The CI runs it on every push, in the coherence job.
check-selftest:
	@python3 scripts/test-check-coherence.py

# The workflows have a linter too, and it belongs to no agent: actionlint reads their syntax,
# their expressions and (through ShellCheck) their `run:` blocks, zizmor their security — an
# action not pinned to a commit, a token left in a checkout, an input interpolated into a shell.
#
# Both are single binaries, and the root installs nothing: when one is missing this says where
# to get it and stops. **The versions are pinned in one place, the `workflows` job of ci.yml**,
# which downloads exactly those and checks them against their published sha256; this target
# reads them from there, and says so when the binary at hand is another one — a newer linter
# knows rules the CI does not, and the other way round.
#
# Outside `all`, like `test-host`: `make` needs nothing but what `make install` installed.
# zizmor also asks GitHub about the pinned actions (a commit that is not the tag its comment
# claims, a known advisory) when GH_TOKEN is set, as it is in the CI; without one it reads the
# files only.
WORKFLOWS_CI := .github/workflows/ci.yml
pinned = $(shell sed -n 's/^ *$(1)_VERSION: *"\{0,1\}\([0-9.]*\)"\{0,1\} *$$/\1/p' $(WORKFLOWS_CI))

lint-workflows:
	@missing=""; \
	for tool in actionlint zizmor; do command -v $$tool >/dev/null 2>&1 || missing="$$missing $$tool"; done; \
	if [ -n "$$missing" ]; then \
		echo "lint-workflows: missing:$$missing. Nothing is installed from here; get"; \
		echo "  actionlint $(call pinned,ACTIONLINT)  https://github.com/rhysd/actionlint/releases/tag/v$(call pinned,ACTIONLINT)"; \
		echo "  zizmor $(call pinned,ZIZMOR)      pipx install zizmor==$(call pinned,ZIZMOR)  (or https://github.com/zizmorcore/zizmor/releases)"; \
		echo "on your PATH — the versions the CI runs ($(WORKFLOWS_CI), job \"workflows\")."; \
		exit 1; \
	fi
	@actionlint -version | head -n 1 | grep -qxF "$(call pinned,ACTIONLINT)" \
		|| echo "lint-workflows: note: this actionlint is not the $(call pinned,ACTIONLINT) the CI runs."
	@zizmor --version | grep -qxF "zizmor $(call pinned,ZIZMOR)" \
		|| echo "lint-workflows: note: this zizmor is not the $(call pinned,ZIZMOR) the CI runs."
	actionlint
	zizmor --no-progress .github/

# The installation documentation, which belongs to no agent either: it describes the five, in
# two languages, for whoever installs them rather than whoever writes them. Standard-library
# Python, like everything else at this root — there is no tooling here to install.
#
# SITE_OUT is what the Pages workflow overrides to build straight into the folder it deploys.
SITE_OUT ?= dist/site

site:
	@python3 scripts/build-site.py --out $(SITE_OUT)

build:
	@for agent in $(AGENTS); do $(MAKE) -C $$agent build || exit 1; done

clean:
	@for agent in $(AGENTS); do $(MAKE) -C $$agent clean || exit 1; done
