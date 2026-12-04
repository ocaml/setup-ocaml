import * as github from "@actions/github";
import { describe, expect, it } from "vite-plus/test";

import * as environment from "./environment.js";
import type * as githubClient from "./github-client.js";
import * as opam from "./opam.js";

type GithubRelease = Awaited<
  ReturnType<githubClient.T["rest"]["repos"]["listReleases"]>
>["data"][number];

type ReleaseFixture = Pick<GithubRelease, "tag_name"> & {
  assets: Pick<
    GithubRelease["assets"][number],
    "browser_download_url" | "name"
  >[];
};

const host = environment.current();
const binarySuffix = `${host.arch}-${host.platform}${host.platform === "windows" ? ".exe" : ""}`;

const asset = (name: string) => ({
  browser_download_url: `https://example.com/${name}`,
  name,
});

const release = (
  version: string,
  assets = [
    asset(`opam-${version}-${binarySuffix}`),
    asset(`opam-${version}-${binarySuffix}.sig`),
  ]
) => ({ assets, tag_name: version }) satisfies ReleaseFixture;

const clientOfPages = (pages: ReleaseFixture[][]) =>
  github.getOctokit("token", {
    baseUrl: "https://api.github.test",
    request: {
      // oxlint-disable-next-line require-await -- fetch requires a promise even for in-memory responses
      fetch: async (input: string | URL | Request) => {
        const url = new URL(input instanceof Request ? input.url : input);
        const page = Number(url.searchParams.get("page") ?? "1");
        const data = pages[page - 1];

        if (url.pathname !== "/repos/ocaml/opam/releases" || !data) {
          return Response.json({ message: "Not Found" }, { status: 404 });
        }

        const headers = new Headers();

        if (page < pages.length) {
          url.searchParams.set("page", String(page + 1));
          headers.set("link", `<${url.href}>; rel="next"`);
        }

        return Response.json(data, { headers });
      },
    },
  });

describe("opam.findLatestReleaseExn", () => {
  it("finds a stable release after a page containing only prereleases", async () => {
    const client = clientOfPages([
      [release("2.7.0-alpha1")],
      [release("2.6.1")],
    ]);

    await expect(
      opam.findLatestReleaseExn(client, { allowPrerelease: false, host })
    ).resolves.toStrictEqual({
      binaryUrl: `https://example.com/opam-2.6.1-${binarySuffix}`,
      signatureUrl: `https://example.com/opam-2.6.1-${binarySuffix}.sig`,
      version: "2.6.1",
    });
  });

  it("selects the highest semantic version across all pages", async () => {
    const client = clientOfPages([
      [release("2.6.9")],
      [release("2.6.10")],
      [release("2.6.2")],
    ]);

    await expect(
      opam.findLatestReleaseExn(client, { allowPrerelease: false, host })
    ).resolves.toHaveProperty("version", "2.6.10");
  });

  it.each([
    { allowPrerelease: false, version: "2.6.1" },
    { allowPrerelease: true, version: "2.7.0-alpha1" },
  ])(
    "selects $version when allowPrerelease is $allowPrerelease",
    async ({ allowPrerelease, version }) => {
      const client = clientOfPages([
        [release("2.7.0-alpha1"), release("invalid"), release("2.6.1")],
      ]);

      await expect(
        opam.findLatestReleaseExn(client, { allowPrerelease, host })
      ).resolves.toHaveProperty("version", version);
    }
  );

  it("preserves the built-in stable version bound", async () => {
    const client = clientOfPages([[release("2.7.0"), release("2.6.1")]]);

    await expect(
      opam.findLatestReleaseExn(client, { allowPrerelease: false, host })
    ).resolves.toHaveProperty("version", "2.6.1");
  });

  it("falls back from a source-only release to a binary on a later page", async () => {
    const client = clientOfPages([
      [release("2.6.2", [asset("opam-2.6.2.tar.gz")])],
      [release("2.6.1")],
    ]);

    await expect(
      opam.findLatestReleaseExn(client, { allowPrerelease: false, host })
    ).resolves.toHaveProperty("version", "2.6.1");
  });

  it("selects the .exe asset and signature on Windows", async () => {
    const client = clientOfPages([
      [
        release("2.6.1", [
          asset("opam-2.6.1-x86_64-windows.exe"),
          asset("opam-2.6.1-x86_64-windows.exe.sig"),
        ]),
      ],
    ]);

    await expect(
      opam.findLatestReleaseExn(client, {
        allowPrerelease: false,
        host: {
          arch: "x86_64",
          platform: "windows",
        },
      })
    ).resolves.toStrictEqual({
      binaryUrl: "https://example.com/opam-2.6.1-x86_64-windows.exe",
      signatureUrl: "https://example.com/opam-2.6.1-x86_64-windows.exe.sig",
      version: "2.6.1",
    });
  });

  it("rejects an unsigned binary even if an older signed binary exists", async () => {
    const client = clientOfPages([
      [release("2.6.2", [asset(`opam-2.6.2-${binarySuffix}`)])],
      [release("2.6.1")],
    ]);

    await expect(
      opam.findLatestReleaseExn(client, { allowPrerelease: false, host })
    ).rejects.toThrow(
      `Failed to find the signature 'opam-2.6.2-${binarySuffix}.sig' in the opam 2.6.2 release. Refusing to install an unsigned opam binary.`
    );
  });

  it("reports when GitHub returns no releases", async () => {
    const client = clientOfPages([[]]);

    await expect(
      opam.findLatestReleaseExn(client, { allowPrerelease: false, host })
    ).rejects.toThrow(
      "The GitHub API returned no releases for ocaml/opam. Retry the workflow and check GitHub's status if the problem persists."
    );
  });

  it("reports the built-in range and release count when no stable release matches", async () => {
    const client = clientOfPages([
      [release("2.7.0"), release("2.7.0-alpha1")],
      [release("invalid")],
    ]);

    await expect(
      opam.findLatestReleaseExn(client, { allowPrerelease: false, host })
    ).rejects.toThrow(
      "No opam release matched the built-in range '<2.7.0' (allow-prerelease-opam: false, releases received: 3). Check opam releases and your setup-ocaml version."
    );
  });

  it("reports the prerelease setting when no version tag matches", async () => {
    const client = clientOfPages([[release("invalid")]]);

    await expect(
      opam.findLatestReleaseExn(client, { allowPrerelease: true, host })
    ).rejects.toThrow(
      "No opam release matched the built-in range '*' (allow-prerelease-opam: true, releases received: 1). Check opam releases and your setup-ocaml version."
    );
  });

  it("preserves GitHub API errors", async () => {
    const client = clientOfPages([]);

    await expect(
      opam.findLatestReleaseExn(client, { allowPrerelease: false, host })
    ).rejects.toMatchObject({
      message: "Not Found",
      status: 404,
    });
  });
});
