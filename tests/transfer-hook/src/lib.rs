//! Minimal Token-2022 Transfer Hook fixture for LiteSVM.
//!
//! Execute accounts:
//! 0. Source token account
//! 1. Mint
//! 2. Destination token account
//! 3. Transfer authority
//! 4. ExtraAccountMetaList validation account
//! 5. Writable fixture state
//!
//! State layout:
//! byte 0: mode (0 = success, 1 = reject)
//! bytes 1..9: successful invocation counter (u64 LE)
//!
//! Execute data:
//! 8-byte discriminator + u64 amount

#![no_std]

use pinocchio::{
    account_info::AccountInfo,
    no_allocator,
    nostd_panic_handler,
    program_entrypoint,
    program_error::ProgramError,
    pubkey::Pubkey,
    ProgramResult,
};

program_entrypoint!(process, 8);
no_allocator!();
nostd_panic_handler!();

const EXECUTE_DISCRIMINATOR: [u8; 8] =
    [105, 37, 101, 197, 75, 251, 102, 26];

const STATE_LEN: usize = 9;
const MODE_SUCCESS: u8 = 0;
const MODE_REJECT: u8 = 1;

fn process(
    _program_id: &Pubkey,
    accounts: &[AccountInfo],
    data: &[u8],
) -> ProgramResult {
    if data.len() != 16 || data[..8] != EXECUTE_DISCRIMINATOR {
        return Err(ProgramError::InvalidInstructionData);
    }

    // Token-2022 Execute account order:
    // source, mint, destination, authority, validation state, extra accounts.
    let state = accounts
        .get(5)
        .ok_or(ProgramError::NotEnoughAccountKeys)?;

    if state.owner() != _program_id {
        return Err(ProgramError::IncorrectProgramId);
    }

    if !state.is_writable() || state.data_len() < STATE_LEN {
        return Err(ProgramError::InvalidAccountData);
    }

    let state_data = unsafe { state.borrow_mut_data_unchecked() };

    match state_data[0] {
        MODE_REJECT => {
            // Deliberately reject the transfer.
            Err(ProgramError::Custom(1))
        }

        MODE_SUCCESS => {
            let mut counter_bytes = [0u8; 8];
            counter_bytes.copy_from_slice(&state_data[1..9]);

            let counter = u64::from_le_bytes(counter_bytes)
                .checked_add(1)
                .ok_or(ProgramError::ArithmeticOverflow)?;

            state_data[1..9].copy_from_slice(&counter.to_le_bytes());

            Ok(())
        }

        _ => Err(ProgramError::InvalidAccountData),
    }
}
