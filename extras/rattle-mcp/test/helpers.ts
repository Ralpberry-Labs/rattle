// Copyright 2026 The rattle-mcp authors
// SPDX-License-Identifier: Apache-2.0

import * as path from "node:path";
import { fileURLToPath } from "node:url";

/** Tests run from dist/test/, so the package is two folders up and the repository four. */
const here = path.dirname(fileURLToPath(import.meta.url));
export const PKG = path.resolve(here, "..", "..");
export const REPO = path.resolve(PKG, "..", "..");
export const RATTLE = path.join(REPO, "rattle");
export const FIXTURES = path.join(PKG, "test", "fixtures");
