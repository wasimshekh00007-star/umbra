pragma circom 2.1.6;
include "lib.circom";

// Anyone holding the position opening (keeper hint) can prove equity < maintenance margin.
// The owner's spending key is NOT needed and the keeper cannot redirect funds.
template Liquidate(depth) {
    signal input root;
    signal input posNullifier;
    signal input pNear;
    signal input pBtc;
    signal input fNear;
    signal input fBtc;

    signal input ownerPub;
    signal input market;
    signal input side;
    signal input size;
    signal input entry;
    signal input margin;
    signal input fEntry;
    signal input posBlinding;
    signal input pathElements[depth];
    signal input pathIndices[depth];

    component pc = PositionCommitment();
    pc.f[0] <== ownerPub; pc.f[1] <== market; pc.f[2] <== side; pc.f[3] <== size;
    pc.f[4] <== entry; pc.f[5] <== margin; pc.f[6] <== fEntry; pc.f[7] <== posBlinding;

    component mr = MerkleRoot(depth);
    mr.leaf <== pc.out;
    for (var i = 0; i < depth; i++) { mr.pathElements[i] <== pathElements[i]; mr.pathIndices[i] <== pathIndices[i]; }
    mr.root === root;

    component nf = Poseidon(2);
    nf.inputs[0] <== posBlinding; nf.inputs[1] <== pc.out;
    nf.out === posNullifier;

    component r5 = Range(48); r5.in <== pNear;
    component r6 = Range(48); r6.in <== pBtc;
    component r7 = Range(60); r7.in <== fNear;
    component r8 = Range(60); r8.in <== fBtc;

    component px = SelectMarket(); px.market <== market; px.a <== pNear; px.b <== pBtc;
    component fx = SelectMarket(); fx.market <== market; fx.a <== fNear; fx.b <== fBtc;

    component gl = GainLoss();
    gl.side <== side; gl.size <== size; gl.entry <== entry; gl.price <== px.out;
    gl.fEntry <== fEntry; gl.fNow <== fx.out;

    // margin*1e10 + gain*1e4 < loss*1e4 + notional*MAINT_BPS
    component under = Lt(128);
    under.a <== margin * 10000000000 + gl.gain * 10000;
    under.b <== gl.loss * 10000 + size * px.out * MAINT_BPS();
    under.out === 1;
}

component main {public [root, posNullifier, pNear, pBtc, fNear, fBtc]} = Liquidate(20);
