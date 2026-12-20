// API calls for Traceability (routes/tracematrix.ts; contract in shared/tracematrix.ts). They go through the client's
// `request`, so errors read the same as everywhere else. The offline preview (VITE_MOCK=1) works its matrix out from
// the preview's own invented project (trace-mock.ts), and is told plainly that building a package needs the server.
import type { TraceMatrixView } from '@shared/tracematrix.ts';
import { ApiError, MOCK, request } from '../../api/client.ts';
import { fileNameOf } from './trace-logic.ts';

const path = (p: string, rest = '') => `/projects/${encodeURIComponent(p)}/trace-matrix${rest}`;

export interface PackageFile { id: string; fileName: string; blob: Blob }
export const traceApi = {
  view: async (p: string): Promise<TraceMatrixView> => (MOCK ? (await import('./trace-mock.ts')).mockView(p) : request<TraceMatrixView>('GET', path(p))),
  /** Builds a package. The answer is the zip itself: the server keeps a record, not the file. */
  build: async (p: string): Promise<PackageFile> => {
    if (MOCK) throw new ApiError('invalid', 'The offline preview does not build packages. Run Document Forge with its server to do it.', 400);
    const res = await request<Response>('POST', path(p, '/packages'), undefined, { raw: true });
    return { id: res.headers.get('x-package-id') ?? '', fileName: fileNameOf(res.headers.get('content-disposition')), blob: await res.blob() };
  },
};
