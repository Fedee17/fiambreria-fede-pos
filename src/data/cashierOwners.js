export const cashierOwners = [
  { slot: 1, name: "Fede" },
  { slot: 2, name: "María" },
  { slot: 3, name: "Juan" },
];

export const defaultOwnerSlot = cashierOwners[0].slot;
export const ownerName = (slot) => cashierOwners.find((owner) => owner.slot === slot)?.name;
