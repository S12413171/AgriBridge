import { getAddress, ZeroAddress, type Provider } from "ethers";

export async function validateTraceabilityContract(
  provider: Provider,
  expectedChainId: bigint,
  configuredAddress: string,
): Promise<string> {
  if (expectedChainId <= 0n) {
    throw new TypeError("Expected chain ID must be positive.");
  }
  const actualChain = await provider.getNetwork();
  if (actualChain.chainId !== expectedChainId) {
    throw new Error(
      `Traceability chain ID mismatch: expected ${expectedChainId}, connected to ${actualChain.chainId}.`,
    );
  }

  const address = getAddress(configuredAddress);
  if (address === ZeroAddress) {
    throw new TypeError("Traceability contract address cannot be the zero address.");
  }
  const deployedCode = await provider.getCode(address);
  if (deployedCode === "0x") {
    throw new Error(`No contract bytecode is deployed at ${address}.`);
  }
  return address;
}
