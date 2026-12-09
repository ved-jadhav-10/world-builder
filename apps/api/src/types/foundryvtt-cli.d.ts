/** The parts of Foundry's official pack tool this app uses (the package ships no types). */
declare module '@foundryvtt/foundryvtt-cli' {
  export interface PackOptions {
    nedb?: boolean;
    yaml?: boolean;
    log?: boolean;
    recursive?: boolean;
    transformEntry?: (entry: Record<string, unknown>, context: unknown) => unknown;
  }
  export function compilePack(src: string, dest: string, options?: PackOptions): Promise<void>;
  export function extractPack(
    src: string,
    dest: string,
    options?: PackOptions & { yamlOptions?: object; folders?: boolean },
  ): Promise<void>;
}
