declare module "qrcode-terminal" {
  interface QrcodeTerminal {
    generate(text: string, options?: { small?: boolean }): void;
  }

  const qrcodeTerminal: QrcodeTerminal;
  export default qrcodeTerminal;
}
