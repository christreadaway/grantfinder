/** One save on the writer page: shows what is running, reports errors, reloads the application. True when it worked. */
export type StepRunner = (label: string, method: 'POST' | 'PUT' | 'DELETE', path: string, body?: unknown) => Promise<boolean>;
