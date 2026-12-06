pragma circom 2.1.6;
include "lib.circom";

// Owner closes a private position at the oracle price; payout becomes a new shielded note.
template ClosePosition(depth) {
    signal input root;
    signal input posNullifier;
    signal input outCommitment;
    signal input pNear;
    signal input pBtc;
    signal input fNear;
    signal input fBtc;

    signal input ownerSk;
    signal input market;
    signal input side;
    signal input size;
    signal input entry;
    signal input margin;
    signal input fEntry;
    signal input posBlinding;
    signal input pathElements[depth];
    signal input pathIndices[depth];
    signal input outBlinding;

    component own = Poseidon(1);
    own.inputs[0] <== ownerSk;
    signal ownerPub <== own.out;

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

    signal pos <== margin * 10000000000 + gl.gain * 10000;
    signal neg <== gl.loss * 10000 + size * px.out * CLOSE_FEE_BPS();
    component isPos = Lt(128);
    isPos.a <== neg; isPos.b <== pos;
    signal diff <== (pos - neg) * isPos.out;
    component dv = DivConst(128, 10000000000);
    dv.num <== diff;
    signal cap <== margin * MAX_PAYOUT_MULT();
    component useCap = Lt(128);
    useCap.a <== cap; useCap.b <== dv.q;
    signal payout <== dv.q + useCap.out * (cap - dv.q);

    component oc = NoteCommitment();
    oc.ownerPub <== ownerPub; oc.amount <== payout; oc.blinding <== outBlinding;
    oc.out === outCommitment;
}

component main {public [root, posNullifier, outCommitment, pNear, pBtc, fNear, fBtc]} = ClosePosition(20);
