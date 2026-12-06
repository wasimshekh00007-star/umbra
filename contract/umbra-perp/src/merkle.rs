//! Append-only incremental Poseidon Merkle tree (Tornado-style) with a ring of recent roots.
use crate::field::{poseidon2, F32};
use near_sdk::near;

pub const DEPTH: usize = 20;
pub const ROOT_HISTORY: usize = 64;

#[near(serializers = [borsh])]
pub struct MerkleTree {
    pub next_index: u32,
    pub zeros: Vec<F32>,
    pub filled: Vec<F32>,
    pub roots: Vec<F32>,
    pub cursor: u32,
}

impl MerkleTree {
    pub fn new() -> Self {
        let mut zeros = vec![[0u8; 32]];
        for i in 0..DEPTH {
            let z = poseidon2(&zeros[i], &zeros[i]);
            zeros.push(z);
        }
        let filled = zeros[..DEPTH].to_vec();
        let roots = vec![zeros[DEPTH]];
        Self { next_index: 0, zeros, filled, roots, cursor: 0 }
    }

    pub fn insert(&mut self, leaf: F32) -> u32 {
        let idx = self.next_index;
        assert!((idx as u64) < (1u64 << DEPTH), "Merkle tree is full");
        let mut cur = leaf;
        let mut i = idx;
        for level in 0..DEPTH {
            let (l, r) = if i % 2 == 0 {
                self.filled[level] = cur;
                (cur, self.zeros[level])
            } else {
                (self.filled[level], cur)
            };
            cur = poseidon2(&l, &r);
            i /= 2;
        }
        self.cursor = (self.cursor + 1) % ROOT_HISTORY as u32;
        if self.roots.len() < ROOT_HISTORY {
            self.roots.push(cur);
        } else {
            self.roots[self.cursor as usize] = cur;
        }
        self.next_index = idx + 1;
        idx
    }

    pub fn root(&self) -> F32 {
        self.roots[self.cursor as usize]
    }

    pub fn is_known_root(&self, r: &F32) -> bool {
        self.roots.iter().any(|x| x == r)
    }
}
