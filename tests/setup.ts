import { afterAll } from 'vitest';
import { removeTempDirs } from './helpers.ts';

// Throwaway folders made by a test file are removed once that file is done.
afterAll(() => removeTempDirs());
