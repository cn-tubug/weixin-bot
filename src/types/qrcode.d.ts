// 类型声明：qrcode 包（无官方类型）
declare module 'qrcode' {
  interface QRCodeOptions {
    width?: number;
    margin?: number;
    color?: { dark?: string; light?: string };
    errorCorrectionLevel?: 'L' | 'M' | 'Q' | 'H';
    [key: string]: unknown;
  }
  export function toDataURL(text: string, options?: QRCodeOptions): Promise<string>;
  export function toCanvas(canvas: unknown, text: string, options?: QRCodeOptions): Promise<unknown>;
  export function toString(text: string, options?: QRCodeOptions): Promise<string>;
  const QRCode: {
    toDataURL: typeof toDataURL;
    toCanvas: typeof toCanvas;
    toString: typeof toString;
  };
  export default QRCode;
}
