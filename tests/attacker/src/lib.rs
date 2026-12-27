//! Attacker program for tests: tries to move or change a BloxVault v2 vault from inside another program.
//! accounts: [vault program, executor, vault, destination, instructions sysvar, system program]
//! data: mode u8 | inner data for the vault program
//! mode 0: call Execute once. 1: call Execute twice in one instruction.
//! mode 2: take lamports from the vault directly. 3: write into the vault's data.
//! mode 4: ask the System program to transfer from the vault. 5: ask the System program to assign the vault to us.
//! 
#![no_std]
use pinocchio::{account_info::AccountInfo, instruction::{AccountMeta, Instruction}, cpi::invoke, program_entrypoint, no_allocator, nostd_panic_handler, program_error::ProgramError, pubkey::Pubkey, ProgramResult};
use pinocchio_system::instructions::{Assign, Transfer};
program_entrypoint!(process, 8);
no_allocator!();
nostd_panic_handler!();
fn process(me: &Pubkey, a: &[AccountInfo], d: &[u8]) -> ProgramResult {
    let [p, ex, v, dest, sys, ..] = a else { return Err(ProgramError::NotEnoughAccountKeys) };
    let mode = d[0];
    match mode {
        2 => { unsafe { *v.borrow_mut_lamports_unchecked() -= 1_000_000; *dest.borrow_mut_lamports_unchecked() += 1_000_000; } return Ok(()); }
        3 => { unsafe { v.borrow_mut_data_unchecked()[20544] ^= 1; } return Ok(()); }
        4 => return Transfer { from: v, to: dest, lamports: 1_000_000 }.invoke(),
        5 => { let _ = me; return Assign { account: v, owner: me }.invoke(); }
        _ => {}
    }
    let metas = [AccountMeta::writable_signer(ex.key()), AccountMeta::writable(v.key()), AccountMeta::writable(dest.key()), AccountMeta::readonly(sys.key())];
    let ix = Instruction { program_id: p.key(), accounts: &metas, data: &d[1..] };
    invoke(&ix, &[ex, v, dest, sys])?;
    if mode == 1 { invoke(&ix, &[ex, v, dest, sys])?; }
    Ok(())
}
