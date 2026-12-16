declare module 'rijndael-js' {
  class Rijndael {
    constructor(key: Buffer, mode: 'cbc' | 'ecb');
    decrypt(ciphertext: Buffer, blockSize: number | string, iv: Buffer): number[];
    encrypt(plaintext: Buffer, blockSize: number | string, iv: Buffer): number[];
  }
  export = Rijndael;
}
