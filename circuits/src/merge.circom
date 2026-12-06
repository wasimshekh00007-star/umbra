pragma circom 2.1.6;
include "lib.circom";

// Join two shielded notes of the same owner into one (amounts stay private).
template Merge(depth) {
    signal input root;
    signal input nullifier1;
    signal input nullifier2;
    signal input outCommitment;

    signal input ownerSk;
    signal input amount1;
    signal input blinding1;
    signal input path1[depth];
    signal input idx1[depth];
    signal input amount2;
    signal input blinding2;
    signal input path2[depth];
    signal input idx2[depth];
    signal input outBlinding;

    component own = Poseidon(1);
    own.inputs[0] <== ownerSk;
    signal ownerPub <== own.out;

    component c1 = NoteCommitment();
    c1.ownerPub <== ownerPub; c1.amount <== amount1; c1.blinding <== blinding1;
    component c2 = NoteCommitment();
    c2.ownerPub <== ownerPub; c2.amount <== amount2; c2.blinding <== blinding2;

    component m1 = MerkleRoot(depth);
    component m2 = MerkleRoot(depth);
    m1.leaf <== c1.out; m2.leaf <== c2.out;
    for (var i = 0; i < depth; i++) {
        m1.pathElements[i] <== path1[i]; m1.pathIndices[i] <== idx1[i];
        m2.pathElements[i] <== path2[i]; m2.pathIndices[i] <== idx2[i];
    }
    m1.root === root;
    m2.root === root;

    component n1 = Poseidon(2);
    n1.inputs[0] <== ownerSk; n1.inputs[1] <== blinding1;
    n1.out === nullifier1;
    component n2 = Poseidon(2);
    n2.inputs[0] <== ownerSk; n2.inputs[1] <== blinding2;
    n2.out === nullifier2;
    // distinct notes (equal nullifiers would let one note be counted twice)
    component same = IsEqual();
    same.in[0] <== nullifier1; same.in[1] <== nullifier2;
    same.out === 0;

    component r1 = Range(64); r1.in <== amount1;
    component r2 = Range(64); r2.in <== amount2;
    signal total <== amount1 + amount2;
    component r3 = Range(64); r3.in <== total;

    component oc = NoteCommitment();
    oc.ownerPub <== ownerPub; oc.amount <== total; oc.blinding <== outBlinding;
    oc.out === outCommitment;
}
component main {public [root, nullifier1, nullifier2, outCommitment]} = Merge(20);
