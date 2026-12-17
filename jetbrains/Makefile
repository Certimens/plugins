# JetBrains plugin (IntelliJ IDEA, PyCharm, WebStorm… one plugin for the platform), .zip package.
#
# The build is Gradle's (build.gradle.kts); this Makefile calls it, and that is all.
# **Nothing is installed from here**: it needs a JDK 21 and Gradle 9.9.4 on the PATH — the
# versions the CI installs (.github/workflows/ci.yml). The repository carries no Gradle
# wrapper: a wrapper is a binary nobody reads, and this repository commits none.
#
#   make install  checks the JDK and Gradle are there, and resolves the dependencies
#   make lint     compiles the two modules and checks the plugin's configuration
#   make test     the core's tests: sensor, body, queue, dictionary (no IDE needed)
#   make build    dist/certimens-jetbrains.zip
#   make verify   the JetBrains plugin verifier, against the IDE compiled against (already
#                 downloaded); VERIFY_FLAGS=-PverifyRecommended for the recommended IDEs
#                 (several, over a gigabyte each, downloaded)
#   make dev      opens a sandbox IDE with the plugin (downloads the IDE the first time)
#   make clean    erases dist/ and build/
#   make publish  uploads dist/certimens-jetbrains.zip to the JetBrains Marketplace
#
# make publish needs JETBRAINS_MARKETPLACE_TOKEN in the environment and curl, and builds
# nothing: what is published is the file already in dist/ — in a release, the CI's own.
# RELEASE=jetbrains-vX.Y.Z names the version; without it the last tag does, or 0.0.0.

GRADLE ?= gradle
GRADLE_FLAGS := --no-daemon --console=plain
VERIFY_FLAGS ?=

.PHONY: install update lint test test-host test-host-clean build verify dev clean publish tools

tools:
	@command -v java >/dev/null 2>&1 || { \
		echo "jetbrains: no JDK on the PATH. Install a JDK 21 (nothing is installed from here)." >&2; exit 1; }
	@command -v $(GRADLE) >/dev/null 2>&1 || { \
		echo "jetbrains: no Gradle on the PATH. Install Gradle 9.9.4 (nothing is installed from here)." >&2; exit 1; }

install: tools
	$(GRADLE) $(GRADLE_FLAGS) :core:dependencies --configuration testRuntimeClasspath >/dev/null

# The versions are pinned in the two build files; raising one is an edit there, then `make`.
update:
	@echo "jetbrains: versions are pinned in build.gradle.kts and core/build.gradle.kts."

lint: tools
	$(GRADLE) $(GRADLE_FLAGS) :core:compileKotlin compileKotlin verifyPluginProjectConfiguration

test: tools
	$(GRADLE) $(GRADLE_FLAGS) :core:test

# What no unit test can tell — does the plugin load, do its listeners fire — is tried by hand
# in the sandbox IDE (`make dev`, TESTING.md) and by the plugin verifier (`make verify`).
test-host:
	@echo "jetbrains: no automated host test — see jetbrains/TESTING.md (make dev, make verify)."

test-host-clean:
	@true

build: tools
	@rm -rf build/distributions
	$(GRADLE) $(GRADLE_FLAGS) buildPlugin
	@mkdir -p dist
	@cp build/distributions/certimens-jetbrains-*.zip dist/certimens-jetbrains.zip
	@echo "dist/certimens-jetbrains.zip"

verify: tools
	$(GRADLE) $(GRADLE_FLAGS) $(VERIFY_FLAGS) verifyPlugin

dev: tools
	$(GRADLE) $(GRADLE_FLAGS) runIde

clean:
	rm -rf dist build core/build

# The Marketplace's upload API, and not Gradle's publishPlugin, which builds the package again.
# The token goes to curl on its standard input: an argument is readable by every process.
publish:
	@[ -n "$$JETBRAINS_MARKETPLACE_TOKEN" ] || { \
		echo "jetbrains: JETBRAINS_MARKETPLACE_TOKEN is empty." >&2; exit 1; }
	@[ -f dist/certimens-jetbrains.zip ] || { \
		echo "jetbrains: no dist/certimens-jetbrains.zip — make build first." >&2; exit 1; }
	@printf 'header = "Authorization: Bearer %s"\n' "$$JETBRAINS_MARKETPLACE_TOKEN" | \
		curl --config - --proto '=https' --fail-with-body --silent --show-error --max-time 300 \
			--form xmlId=fr.certimens.jetbrains \
			--form file=@dist/certimens-jetbrains.zip \
			https://plugins.jetbrains.com/api/updates/upload
	@echo
