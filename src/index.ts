#!/usr/bin/env node
import { serveStdio } from "@modelcontextprotocol/server/stdio";

import { DataStore, DEFAULT_DATA_URL, dataUrl, defaultCacheDir } from "./data.js";
import { SERVER_NAME, SERVER_VERSION, createServer } from "./server.js";

const HELP = `${SERVER_NAME} ${SERVER_VERSION}
Building permits and council rezoning votes near a Vancouver address, from city open data.
It speaks MCP over stdio and is meant to be started by an MCP client, not run by hand.

Usage: ${SERVER_NAME} [--version | --help]

Environment:
  PERMITS_NEARBY_DATA_URL    Where the published data is. An https: URL, a
                             file: URL, or an absolute directory path.
                             Defaults to ${DEFAULT_DATA_URL}
  PERMITS_NEARBY_CACHE_DIR   Where downloaded data is cached. An absolute path,
                             or one starting with ~/. Defaults to the XDG cache
                             directory, or %LOCALAPPDATA% on Windows.

The server reads static files published once a day. It does not call the
City of Vancouver's API, and it is not a City of Vancouver service.

https://github.com/ACHultman/permits-nearby
`;

function main(): void {
  const args = process.argv.slice(2);
  // No process.exit() after these: it can cut off output still on its way down a pipe.
  if (args[0] === "--version" || args[0] === "-v") {
    process.stdout.write(`${SERVER_VERSION}\n`);
    return;
  }
  if (args[0] === "--help" || args[0] === "-h") {
    process.stdout.write(HELP);
    return;
  }
  if (args.length > 0) {
    // Starting anyway would leave a typo waiting on stdin for a client that is not there.
    process.stderr.write(`${SERVER_NAME}: unknown argument ${JSON.stringify(args[0])}. Try --help.\n`);
    process.exitCode = 2;
    return;
  }

  // One store for the life of the process, shared by every connection.
  // Nothing is fetched until a tool is called.
  const store = new DataStore({ base: dataUrl(), cacheDir: defaultCacheDir() });

  // serveStdio reads the client's opening message and serves whichever
  // protocol era it speaks: 2026-07-28, or the 2025 initialize handshake.
  // It also closes when stdin does, which is how a client says goodbye.
  const handle = serveStdio(() => createServer({ store }), {
    onerror: (error) => {
      console.error(`${SERVER_NAME}: ${error.message}`);
    },
  });

  // stdout belongs to the protocol. Anything for a human goes to stderr.
  console.error(`${SERVER_NAME} ${SERVER_VERSION} on stdio, data from ${store.base.href}, cache in ${store.cacheDir}`);

  for (const signal of ["SIGINT", "SIGTERM"] as const) {
    process.once(signal, () => {
      void handle.close().finally(() => process.exit(0));
    });
  }
}

try {
  main();
} catch (error) {
  console.error(`${SERVER_NAME}: ${error instanceof Error ? error.message : String(error)}`);
  process.exitCode = 1;
}
