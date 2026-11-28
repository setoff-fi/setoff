// The demo reader: the observer, a non-trading member of every epoch from epoch 2 whose QoreSeal seed is published on
// purpose (also in deployments/qorechain-diana.json), so anyone can open the member view. Testnet only.
export const DEMO_READER = {
  address: "qor14ug5kgf6xqzcslw5ttywkwxe0k80uhl4zhvhpp",
  sealSeedHex: "bb842add97af60a8eb584faf0c4689f1457448bb8fa8101801590c8650d275b8",
} as { address: string; sealSeedHex: string } | null;
