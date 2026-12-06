pragma circom 2.1.6;
include "lib.circom";

// Proves a new note commits to exactly the publicly deposited amount.
template Deposit() {
    signal input commitment;
    signal input amount;
    signal input ownerPub;
    signal input blinding;
    component r = Range(64); r.in <== amount;
    component c = NoteCommitment();
    c.ownerPub <== ownerPub; c.amount <== amount; c.blinding <== blinding;
    c.out === commitment;
}
component main {public [commitment, amount]} = Deposit();
