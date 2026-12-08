# Examples

## Using the official GitHub Pages actions to deploy odoc to GitHub Pages

```yml
name: Deploy odoc to GitHub Pages

on:
  push:
    branches:
      - main

permissions: read-all

concurrency:
  group: deploy-odoc
  cancel-in-progress: true

jobs:
  deploy-odoc:
    name: Deploy odoc to GitHub Pages

    permissions:
      contents: read
      id-token: write
      pages: write

    runs-on: ubuntu-latest

    environment:
      name: github-pages
      url: ${{ steps.deployment.outputs.page_url }}

    steps:
      - name: Checkout tree
        uses: actions/checkout@v6

      - name: Set-up OCaml
        uses: ocaml/setup-ocaml@v3
        with:
          ocaml-compiler: 5

      - name: Install dependencies
        run: opam install . --deps-only --with-doc

      - name: Build documentation
        run: opam exec -- dune build @doc

      - name: Set-up Pages
        uses: actions/configure-pages@v5

      - name: Upload artifact
        uses: actions/upload-pages-artifact@v4
        with:
          path: _build/default/_doc/_html

      - id: deployment
        name: Deploy odoc to GitHub Pages
        uses: actions/deploy-pages@v4
```

## Using glob patterns to filter local packages

Consult the [`@actions/glob`](https://github.com/actions/toolkit/tree/main/packages/glob) package for supported patterns.

```yml
steps:
  - name: Checkout tree
    uses: actions/checkout@v6

  - name: Set-up OCaml
    uses: ocaml/setup-ocaml@v3
    with:
      ocaml-compiler: ${{ matrix.ocaml-compiler }}
      opam-local-packages: |
        *.opam
        !exclude.opam
```

## Using MSVC on Windows

```yml
runs-on: windows-latest

steps:
  - name: Checkout tree
    uses: actions/checkout@v6

  - name: Set-up OCaml with MSVC
    uses: ocaml/setup-ocaml@v3
    with:
      ocaml-compiler: "5.5"
      windows-compiler: msvc
```

## Using MSYS2 on Windows

```yml
runs-on: windows-latest

steps:
  - name: Checkout tree
    uses: actions/checkout@v6

  - name: Set-up OCaml with MSYS2
    uses: ocaml/setup-ocaml@v3
    with:
      ocaml-compiler: "5.5"
      windows-environment: msys2
```

## Using a custom OCaml compiler

To use a custom or unreleased OCaml compiler, create a custom [opam repository](https://opam.ocaml.org/doc/Manual.html#Repositories) containing the compiler package and add it via the `opam-repositories` input. When specifying a compiler from a custom repository, you must use the full opam package name rather than a semver version range, because semver resolution only queries the official [opam-repository](https://github.com/ocaml/opam-repository).

```yml
steps:
  - name: Checkout tree
    uses: actions/checkout@v6

  - name: Set-up OCaml
    uses: ocaml/setup-ocaml@v3
    with:
      ocaml-compiler: ocaml-base-compiler.5.5.0~dev
      opam-repositories: |
        custom: git+https://github.com/<username>/<custom-opam-repository>.git
        default: git+https://github.com/ocaml/opam-repository.git
```

## Using OxCaml

To use [OxCaml](https://oxcaml.org), add the [OxCaml opam repository](https://github.com/oxcaml/opam-repository) ahead of `default` in `opam-repositories` and specify the full compiler package name in `ocaml-compiler` (for example, `ocaml-variants.5.4.0+ox`).

> [!WARNING]
> Do not pass a bare variant version such as `5.4.0+ox` to `ocaml-compiler`. Semantic Versioning ignores `+ox` as build metadata, so `setup-ocaml` silently resolves it to `ocaml-base-compiler.5.4.0` from the official `opam-repository` instead of installing OxCaml. Always use the full opam package name (`ocaml-variants.5.4.0+ox`).

The `opam-repositories` input must be a string containing a YAML mapping of `name: URL` pairs (not a YAML list with `-` dashes). Repositories listed first take priority over later ones, so `ox` must appear before `default`. Because `oxcaml/opam-repository` changes frequently, pinning it to a specific commit hash (`#<commit-sha>`) keeps CI builds reproducible (omit `#<commit-sha>` to track the latest default branch instead):

```yml
steps:
  - name: Checkout tree
    uses: actions/checkout@v6

  - name: Set-up OCaml
    uses: ocaml/setup-ocaml@v3
    with:
      ocaml-compiler: ocaml-variants.5.4.0+ox
      opam-repositories: |
        ox: git+https://github.com/oxcaml/opam-repository.git#<commit-sha>
        default: https://opam.ocaml.org
```

### Using OxCaml in a CI matrix

OxCaml currently supports glibc-based Linux and macOS on x86_64 and ARM64 (Windows and musl-based distributions such as Alpine are not supported). To test against OxCaml alongside standard OCaml compilers in a matrix, add an explicit `include` entry for a supported OS and pass `opam-repositories` as a multi-line string.

Because GitHub Actions does not apply an action's default value when an input is explicitly set to an empty expression, provide a fallback to the default repository in `with:` (note the double quotes around the expression, which are required in YAML because the fallback string contains `: `):

```yml
runs-on: ${{ matrix.os }}

strategy:
  matrix:
    os:
      - ubuntu-latest
      - macos-latest
      - windows-latest
    ocaml-compiler:
      - "5.3"
      - "5.4"
      - "5.5"
    include:
      - os: ubuntu-latest
        ocaml-compiler: ocaml-variants.5.4.0+ox
        opam-repositories: |
          ox: git+https://github.com/oxcaml/opam-repository.git#<commit-sha>
          default: https://opam.ocaml.org
  fail-fast: false

steps:
  - name: Checkout tree
    uses: actions/checkout@v6

  - name: Set-up OCaml
    uses: ocaml/setup-ocaml@v3
    with:
      ocaml-compiler: ${{ matrix.ocaml-compiler }}
      opam-repositories: "${{ matrix.opam-repositories || 'default: https://opam.ocaml.org' }}"
```

> [!NOTE]
> Building OxCaml for the first time on a cache miss can take more than 20 minutes. Subsequent runs reuse the opam cache created by `setup-ocaml` as long as the cache key stays the same. Because `opam-repositories` URLs are part of the cache key, updating the pinned commit hash triggers a fresh compiler build.

## Using opam lock files

To use dependencies specified by [opam lock files](https://opam.ocaml.org/doc/Manual.html#opam-lock), set the `OPAMLOCKED` environment variable to `locked` in the setup-ocaml step. This ensures that `opam pin` uses the `.opam.locked` files, so subsequent `opam install . --deps-only --locked` correctly installs the locked dependencies.

```yml
steps:
  - name: Checkout tree
    uses: actions/checkout@v6

  - name: Set-up OCaml
    uses: ocaml/setup-ocaml@v3
    with:
      ocaml-compiler: "5.5"
    env:
      OPAMLOCKED: locked

  - name: Install dependencies
    run: opam install . --deps-only --locked
```

## Using with [Containers](https://docs.github.com/en/actions/reference/workflow-syntax-for-github-actions#jobsjob_idcontainer)

```yml
runs-on: ubuntu-latest

container: ${{ matrix.container }}

strategy:
  matrix:
    container:
      - debian:latest
      - ubuntu:latest
  fail-fast: false

steps:
  - name: Checkout tree
    uses: actions/checkout@v6

  - name: Retrieve new lists of system packages
    run: apt-get update

  - name: Install system packages
    run: apt-get --yes install bubblewrap curl darcs gcc git m4 make mercurial patch rsync sudo unzip

  - name: Set-up OCaml
    uses: ocaml/setup-ocaml@v3
    with:
      ocaml-compiler: 5
      cache-prefix: v1-${{ matrix.container }}
      opam-disable-sandboxing: true
```
