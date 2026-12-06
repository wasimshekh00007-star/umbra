pragma circom 2.1.6;

include "../node_modules/circomlib/circuits/poseidon.circom";
include "../node_modules/circomlib/circuits/bitify.circom";
include "../node_modules/circomlib/circuits/comparators.circom";
include "../node_modules/circomlib/circuits/mux1.circom";
include "../node_modules/circomlib/circuits/babyjub.circom";
include "../node_modules/circomlib/circuits/escalarmulany.circom";

// ---------------------------------------------------------------------------
// Umbra shared constants (must match contract + frontend)
//   amounts : micro-USDC (6 decimals)
//   prices  : micro-USD  (6 decimals)
//   size    : base asset in 1e-6 units
//   S * P   : notional in micro-USDC * 1e6
// ---------------------------------------------------------------------------
function MAX_LEVERAGE() { return 20; }
function MIN_MARGIN() { return 5000000; }            // 5 USDC
function MAX_NOTIONAL_SCALED() { return 100000000000000000; } // 100k USDC * 1e12
function OPEN_FEE_BPS() { return 5; }                // 0.05%
function CLOSE_FEE_BPS() { return 5; }               // 0.05%
function MAINT_BPS() { return 250; }                 // 2.5% maintenance margin
function MAX_PAYOUT_MULT() { return 10; }            // payout capped at 10x margin (900% ROI)

template Range(n) {
    signal input in;
    component b = Num2Bits(n);
    b.in <== in;
}

// out = 1 if a < b (both must be < 2^n)
template Lt(n) {
    signal input a;
    signal input b;
    signal output out;
    component c = LessThan(n);
    c.in[0] <== a;
    c.in[1] <== b;
    out <== c.out;
}

// Constrain a <= b
template AssertLe(n) {
    signal input a;
    signal input b;
    component c = LessEqThan(n);
    c.in[0] <== a;
    c.in[1] <== b;
    c.out === 1;
}

template AssertBool() {
    signal input in;
    in * (in - 1) === 0;
}

// q = floor(num / den), with den a constant
template DivConst(n, den) {
    signal input num;
    signal output q;
    signal r;
    q <-- num \ den;
    r <-- num % den;
    num === q * den + r;
    component rr = Lt(n);
    rr.a <== r;
    rr.b <== den;
    rr.out === 1;
    component qr = Range(n);
    qr.in <== q;
}

template MerkleRoot(depth) {
    signal input leaf;
    signal input pathElements[depth];
    signal input pathIndices[depth];
    signal output root;
    component h[depth];
    component ml[depth];
    component mr[depth];
    signal cur[depth + 1];
    cur[0] <== leaf;
    for (var i = 0; i < depth; i++) {
        pathIndices[i] * (pathIndices[i] - 1) === 0;
        ml[i] = Mux1();
        ml[i].c[0] <== cur[i];
        ml[i].c[1] <== pathElements[i];
        ml[i].s <== pathIndices[i];
        mr[i] = Mux1();
        mr[i].c[0] <== pathElements[i];
        mr[i].c[1] <== cur[i];
        mr[i].s <== pathIndices[i];
        h[i] = Poseidon(2);
        h[i].inputs[0] <== ml[i].out;
        h[i].inputs[1] <== mr[i].out;
        cur[i + 1] <== h[i].out;
    }
    root <== cur[depth];
}

// Position commitment: Poseidon(ownerPub, market, side, size, entry, margin, fEntry, blinding)
template PositionCommitment() {
    signal input f[8];
    signal output out;
    component p = Poseidon(8);
    for (var i = 0; i < 8; i++) { p.inputs[i] <== f[i]; }
    out <== p.out;
}

// Balance note commitment: Poseidon(ownerPub, amount, blinding)
template NoteCommitment() {
    signal input ownerPub;
    signal input amount;
    signal input blinding;
    signal output out;
    component p = Poseidon(3);
    p.inputs[0] <== ownerPub;
    p.inputs[1] <== amount;
    p.inputs[2] <== blinding;
    out <== p.out;
}

// Select price / funding index for market (0 = NEAR, 1 = BTC)
template SelectMarket() {
    signal input market;
    signal input a;
    signal input b;
    signal output out;
    market * (market - 1) === 0;
    out <== a + market * (b - a);
}

// Equity of a position, scaled by 1e6 (micro-USDC * 1e6), expressed as gain/loss pair.
// equityScaled = margin*1e6 + gain - loss
// long : gain = S*P + S*Fe ; loss = S*E + S*Fn
// short: gain = S*E + S*Fn ; loss = S*P + S*Fe
template GainLoss() {
    signal input side; // 0 = long, 1 = short
    signal input size;
    signal input entry;
    signal input price;
    signal input fEntry;
    signal input fNow;
    signal output gain;
    signal output loss;
    signal sp; signal se; signal sfe; signal sfn;
    sp <== size * price;
    se <== size * entry;
    sfe <== size * fEntry;
    sfn <== size * fNow;
    signal longGain; signal shortGain;
    longGain <== sp + sfe;
    shortGain <== se + sfn;
    gain <== longGain + side * (shortGain - longGain);
    loss <== (se + sfn) + side * ((sp + sfe) - (se + sfn));
}

// Shared-key encryption of the position opening to the keeper key (BabyJubJub ECDH + Poseidon keystream)
template KeeperHint(n) {
    signal input ephSk;
    signal input keeperPub[2];
    signal input msg[n];
    signal output ephPub[2];
    signal output ct[n];

    component pk = BabyPbk();
    pk.in <== ephSk;
    ephPub[0] <== pk.Ax;
    ephPub[1] <== pk.Ay;

    component bits = Num2Bits(253);
    bits.in <== ephSk;
    component mul = EscalarMulAny(253);
    for (var i = 0; i < 253; i++) { mul.e[i] <== bits.out[i]; }
    mul.p[0] <== keeperPub[0];
    mul.p[1] <== keeperPub[1];

    component ks[n];
    for (var i = 0; i < n; i++) {
        ks[i] = Poseidon(3);
        ks[i].inputs[0] <== mul.out[0];
        ks[i].inputs[1] <== mul.out[1];
        ks[i].inputs[2] <== i;
        ct[i] <== msg[i] + ks[i].out;
    }
}
