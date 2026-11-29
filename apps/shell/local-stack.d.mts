export declare const LOCAL_PORTS: Readonly<{ api: number; edge: number; web: number }>;
export interface LocalStack { host: string; api: string; edge: string; web: string }
export declare function localStack(env?: Record<string, string | undefined>): LocalStack;
export interface LocalProxyEntry { target: string; changeOrigin: boolean; ws?: boolean; headers: Record<string, string>; rewrite: (p: string) => string }
export declare function localProxy(env?: Record<string, string | undefined>): Record<"/__api" | "/__edge", LocalProxyEntry>;
