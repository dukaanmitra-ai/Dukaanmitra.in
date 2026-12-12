import path from 'path';
import { fileURLToPath } from 'url';
import Module from 'module';

const workspaceDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const internalModule = Module as unknown as {
  _resolveFilename: (
    request: string,
    parent: unknown,
    isMain: boolean,
    options?: { paths?: string[] }
  ) => string;
};
const originalResolveFilename = internalModule._resolveFilename;
internalModule._resolveFilename = function (request, parent, isMain, options) {
  if (
    request === 'react' ||
    request.startsWith('react/') ||
    request === 'react-dom' ||
    request.startsWith('react-dom/')
  ) {
    return originalResolveFilename.call(this, request, parent, isMain, {
      ...options,
      paths: [workspaceDir],
    });
  }
  return originalResolveFilename.call(this, request, parent, isMain, options);
};

import '@testing-library/jest-dom';
