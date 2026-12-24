/** The part of Khronos's validator the pipeline uses. The package ships no types. */
declare module "gltf-validator" {
  interface ValidationMessage {
    readonly code: string;
    readonly message: string;
    /** 0 error, 1 warning, 2 information, 3 hint. */
    readonly severity: number;
    readonly pointer?: string;
  }
  interface ValidationReport {
    readonly issues: { readonly messages: readonly ValidationMessage[] };
  }
  const validator: {
    validateBytes(data: Uint8Array, options?: { readonly format?: "glb" | "gltf" }): Promise<ValidationReport>;
  };
  export default validator;
}
