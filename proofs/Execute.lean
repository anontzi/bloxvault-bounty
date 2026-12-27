/-!
# BloxVault v2: the Execute rule as a small model

This is a model of the rules in `program/src/lib.rs`, not the program itself. It does not prove that the Rust code
matches it, or that the signature checks are correct. What it proves is that the rules, as written down here, leave no
gap: SOL only leaves the vault when both signatures are good, the order number matches, and each order runs once.
-/

structure Vault where
  lamports : Nat
  rent     : Nat
  next     : Nat   -- the next order number

structure Order where
  number : Nat
  amount : Nat
  fee    : Nat

/-- `walletOk` and `mldsaOk` say whether the Ed25519 check and the ML-DSA-44 check passed on this exact order. -/
def maxSend : Nat := 1000000000

def execute (v : Vault) (o : Order) (walletOk mldsaOk : Bool) : Option Vault :=
  if walletOk = true ∧ mldsaOk = true ∧ o.number = v.next ∧ o.amount ≤ maxSend ∧
     o.amount + o.fee + v.rent ≤ v.lamports then
    some { v with lamports := v.lamports - (o.amount + o.fee), next := v.next + 1 }
  else none

/-- SOL leaves the vault only if both signatures passed and the order number was the expected one. -/
theorem leaves_only_if_signed (v w : Vault) (o : Order) (a b : Bool)
    (h : execute v o a b = some w) :
    a = true ∧ b = true ∧ o.number = v.next := by
  unfold execute at h
  split at h
  · rename_i hc; exact ⟨hc.1, hc.2.1, hc.2.2.1⟩
  · simp at h

/-- No order moves more than its amount plus its fee, and the vault keeps its rent. -/
theorem bounded (v w : Vault) (o : Order) (a b : Bool) (h : execute v o a b = some w) :
    v.lamports - w.lamports = o.amount + o.fee ∧ o.amount ≤ maxSend ∧ v.rent ≤ w.lamports := by
  unfold execute at h
  split at h
  · rename_i hc
    cases h
    obtain ⟨_, _, _, h4, h5⟩ := hc
    simp only
    omega
  · simp at h

/-- The same order can not run twice. -/
theorem no_replay (v w : Vault) (o : Order) (a b a' b' : Bool)
    (h : execute v o a b = some w) : execute w o a' b' = none := by
  unfold execute at h ⊢
  split at h
  · rename_i hc
    cases h
    simp only
    split
    · rename_i hc2; have := hc.2.2.1; have := hc2.2.2.1; simp at *; omega
    · rfl
  · simp at h

/-- Without both signatures nothing happens, whatever else is right. -/
theorem needs_both (v : Vault) (o : Order) (a b : Bool) (h : ¬(a = true ∧ b = true)) :
    execute v o a b = none := by
  unfold execute
  split
  · rename_i hc; exact absurd ⟨hc.1, hc.2.1⟩ h
  · rfl

/-- A chain of orders: the order numbers only go up, so no old order can run again. -/
theorem number_grows (v w : Vault) (o : Order) (a b : Bool) (h : execute v o a b = some w) :
    w.next = v.next + 1 := by
  unfold execute at h
  split at h
  · cases h; rfl
  · simp at h
