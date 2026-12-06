pragma circom 2.1.6;
include "lib.circom";

// Spend a shielded balance note, open a private position, return change.
template OpenPosition(depth) {
    // public
    signal input root;
    signal input balNullifier;
    signal input posCommitment;
    signal input changeCommitment;
    signal input pNear;
    signal input pBtc;
    signal input fNear;
    signal input fBtc;
    signal input keeperPub[2];
    signal input ephPub[2];
    signal input ct[8];
    // private
    signal input ownerSk;
    signal input balAmount;
    signal input balBlinding;
    signal input pathElements[depth];
    signal input pathIndices[depth];
    signal input market;
    signal input side;
    signal input size;
    signal input margin;
    signal input fee;
    signal input posBlinding;
    signal input changeBlinding;
    signal input ephSk;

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
    nf.out === balNullifier;

    component r1 = Range(64); r1.in <== balAmount;
    component r2 = Range(64); r2.in <== margin;
    component r3 = Range(64); r3.in <== fee;
    component r4 = Range(48); r4.in <== size;
    component r5 = Range(48); r5.in <== pNear;
    component r6 = Range(48); r6.in <== pBtc;
    component r7 = Range(60); r7.in <== fNear;
    component r8 = Range(60); r8.in <== fBtc;
    component sb = AssertBool(); sb.in <== side;

    component szPos = IsZero(); szPos.in <== size; szPos.out === 0;

    signal change <== balAmount - margin - fee;
    component r9 = Range(64); r9.in <== change;

    component px = SelectMarket(); px.market <== market; px.a <== pNear; px.b <== pBtc;
    component fx = SelectMarket(); fx.market <== market; fx.a <== fNear; fx.b <== fBtc;

    signal notional <== size * px.out; // micro-USDC * 1e6

    // leverage <= 20x
    component lev = AssertLe(128);
    lev.a <== notional;
    lev.b <== margin * (MAX_LEVERAGE() * 1000000);
    // min margin
    component mm = AssertLe(64);
    mm.a <== MIN_MARGIN();
    mm.b <== margin;
    // max notional
    component mn = AssertLe(128);
    mn.a <== notional;
    mn.b <== MAX_NOTIONAL_SCALED();
    // open fee: fee * 1e10 >= notional * bps
    component fe = AssertLe(128);
    fe.a <== notional * OPEN_FEE_BPS();
    fe.b <== fee * 10000000000;

    component pc = PositionCommitment();
    pc.f[0] <== ownerPub;
    pc.f[1] <== market;
    pc.f[2] <== side;
    pc.f[3] <== size;
    pc.f[4] <== px.out;
    pc.f[5] <== margin;
    pc.f[6] <== fx.out;
    pc.f[7] <== posBlinding;
    pc.out === posCommitment;

    component ch = NoteCommitment();
    ch.ownerPub <== ownerPub; ch.amount <== change; ch.blinding <== changeBlinding;
    ch.out === changeCommitment;

    component hint = KeeperHint(8);
    hint.ephSk <== ephSk;
    hint.keeperPub[0] <== keeperPub[0];
    hint.keeperPub[1] <== keeperPub[1];
    for (var i = 0; i < 8; i++) { hint.msg[i] <== pc.f[i]; }
    hint.ephPub[0] === ephPub[0];
    hint.ephPub[1] === ephPub[1];
    for (var i = 0; i < 8; i++) { hint.ct[i] === ct[i]; }
}

component main {public [root, balNullifier, posCommitment, changeCommitment, pNear, pBtc, fNear, fBtc, keeperPub, ephPub, ct]} = OpenPosition(20);
