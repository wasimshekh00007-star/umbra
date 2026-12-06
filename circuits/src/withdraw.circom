pragma circom 2.1.6;
include "lib.circom";

// Spend a shielded note, release `amount` publicly to `recipient`, keep change shielded.
template Withdraw(depth) {
    signal input root;
    signal input nullifier;
    signal input changeCommitment;
    signal input amount;
    signal input recipient; // field hash of the NEAR account id (binds the proof to the receiver)

    signal input ownerSk;
    signal input balAmount;
    signal input balBlinding;
    signal input pathElements[depth];
    signal input pathIndices[depth];
    signal input changeBlinding;

    component own = Poseidon(1);
    own.inputs[0] <== ownerSk;
    signal ownerPub <== own.out;

    component bal = NoteCommitment();
    bal.ownerPub <== ownerPub; bal.amount <== balAmount; bal.blinding <== balBlinding;
    component mr = MerkleRoot(depth);
    mr.leaf <== bal.out;
    for (var i = 0; i < depth; i++) { mr.pathElements[i] <== pathElements[i]; mr.pathIndices[i] <== pathIndices[i]; }
    mr.root === root;

    component nf = Poseidon(2);
    nf.inputs[0] <== ownerSk; nf.inputs[1] <== balBlinding;
    nf.out === nullifier;

    component r1 = Range(64); r1.in <== amount;
    signal change <== balAmount - amount;
    component r2 = Range(64); r2.in <== change;

    component ch = NoteCommitment();
    ch.ownerPub <== ownerPub; ch.amount <== change; ch.blinding <== changeBlinding;
    ch.out === changeCommitment;

    signal recipientSq <== recipient * recipient;
}
component main {public [root, nullifier, changeCommitment, amount, recipient]} = Withdraw(20);
