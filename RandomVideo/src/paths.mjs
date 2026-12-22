// The project folder, shared by modules that must not import each other.
import { fileURLToPath } from 'node:url';
import path from 'node:path';

export const PROJECT_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
