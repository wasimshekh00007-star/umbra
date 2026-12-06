//! Generates Winterfell proofs of several sizes for the NEAR gas spike. Output: proofs/<name>.json
use umbra_stark_air::{PublicInputs, WideAir, WorkAir, WIDE};
use winterfell::math::StarkField;
use winterfell::{
    crypto::{hashers::Blake3_256, DefaultRandomCoin, MerkleTree},
    math::{fields::f128::BaseElement, FieldElement},
    matrix::ColMatrix,
    AuxRandElements, BatchingMethod, CompositionPoly, CompositionPolyTrace, DefaultConstraintCommitment,
    DefaultConstraintEvaluator, DefaultTraceLde, FieldExtension, PartitionOptions, ProofOptions, Prover, StarkDomain,
    Trace, TraceInfo, TracePolyTable, TraceTable,
};

struct WorkProver { options: ProofOptions }
impl Prover for WorkProver {
    type BaseField = BaseElement;
    type Air = WorkAir;
    type Trace = TraceTable<BaseElement>;
    type HashFn = Blake3_256<BaseElement>;
    type VC = MerkleTree<Self::HashFn>;
    type RandomCoin = DefaultRandomCoin<Self::HashFn>;
    type TraceLde<E: FieldElement<BaseField = BaseElement>> = DefaultTraceLde<E, Self::HashFn, Self::VC>;
    type ConstraintCommitment<E: FieldElement<BaseField = BaseElement>> = DefaultConstraintCommitment<E, Self::HashFn, Self::VC>;
    type ConstraintEvaluator<'a, E: FieldElement<BaseField = BaseElement>> = DefaultConstraintEvaluator<'a, WorkAir, E>;
    fn get_pub_inputs(&self, t: &Self::Trace) -> PublicInputs { PublicInputs { start: t.get(0, 0), result: t.get(0, t.length() - 1) } }
    fn options(&self) -> &ProofOptions { &self.options }
    fn new_trace_lde<E: FieldElement<BaseField = BaseElement>>(&self, ti: &TraceInfo, mt: &ColMatrix<BaseElement>, d: &StarkDomain<BaseElement>, p: PartitionOptions) -> (Self::TraceLde<E>, TracePolyTable<E>) {
        DefaultTraceLde::new(ti, mt, d, p)
    }
    fn build_constraint_commitment<E: FieldElement<BaseField = BaseElement>>(&self, c: CompositionPolyTrace<E>, n: usize, d: &StarkDomain<BaseElement>, p: PartitionOptions) -> (Self::ConstraintCommitment<E>, CompositionPoly<E>) {
        DefaultConstraintCommitment::new(c, n, d, p)
    }
    fn new_evaluator<'a, E: FieldElement<BaseField = BaseElement>>(&self, air: &'a WorkAir, a: Option<AuxRandElements<E>>, cc: winterfell::ConstraintCompositionCoefficients<E>) -> Self::ConstraintEvaluator<'a, E> {
        DefaultConstraintEvaluator::new(air, a, cc)
    }
}

struct WideProver { options: ProofOptions }
impl Prover for WideProver {
    type BaseField = BaseElement;
    type Air = WideAir;
    type Trace = TraceTable<BaseElement>;
    type HashFn = Blake3_256<BaseElement>;
    type VC = MerkleTree<Self::HashFn>;
    type RandomCoin = DefaultRandomCoin<Self::HashFn>;
    type TraceLde<E: FieldElement<BaseField = BaseElement>> = DefaultTraceLde<E, Self::HashFn, Self::VC>;
    type ConstraintCommitment<E: FieldElement<BaseField = BaseElement>> = DefaultConstraintCommitment<E, Self::HashFn, Self::VC>;
    type ConstraintEvaluator<'a, E: FieldElement<BaseField = BaseElement>> = DefaultConstraintEvaluator<'a, WideAir, E>;
    fn get_pub_inputs(&self, t: &Self::Trace) -> PublicInputs { PublicInputs { start: t.get(0, 0), result: t.get(0, t.length() - 1) } }
    fn options(&self) -> &ProofOptions { &self.options }
    fn new_trace_lde<E: FieldElement<BaseField = BaseElement>>(&self, ti: &TraceInfo, mt: &ColMatrix<BaseElement>, d: &StarkDomain<BaseElement>, p: PartitionOptions) -> (Self::TraceLde<E>, TracePolyTable<E>) {
        DefaultTraceLde::new(ti, mt, d, p)
    }
    fn build_constraint_commitment<E: FieldElement<BaseField = BaseElement>>(&self, c: CompositionPolyTrace<E>, n: usize, d: &StarkDomain<BaseElement>, p: PartitionOptions) -> (Self::ConstraintCommitment<E>, CompositionPoly<E>) {
        DefaultConstraintCommitment::new(c, n, d, p)
    }
    fn new_evaluator<'a, E: FieldElement<BaseField = BaseElement>>(&self, air: &'a WideAir, a: Option<AuxRandElements<E>>, cc: winterfell::ConstraintCompositionCoefficients<E>) -> Self::ConstraintEvaluator<'a, E> {
        DefaultConstraintEvaluator::new(air, a, cc)
    }
}

fn main() {
    if std::env::args().any(|a| a == "--wide") { wide(); return; }
    std::fs::create_dir_all("proofs").unwrap();
    // (name, steps, queries, grinding): ~96-bit and ~128-bit conjectured security, blowup 8
    for (name, n, q, g) in [("n1024_96bit", 1usize << 10, 32usize, 0u32), ("n16384_96bit", 1 << 14, 32, 0), ("n65536_96bit", 1 << 16, 32, 0), ("n16384_128bit", 1 << 14, 40, 16), ("n65536_128bit", 1 << 16, 40, 16)] {
        let start = BaseElement::new(3);
        let mut trace = TraceTable::new(1, n);
        trace.fill(|s| s[0] = start, |_, s| s[0] = s[0].exp(3u32.into()) + BaseElement::new(42));
        let result = trace.get(0, n - 1);
        let options = ProofOptions::new(q, 8, g, FieldExtension::None, 8, 31, BatchingMethod::Linear, BatchingMethod::Linear);
        let t = std::time::Instant::now();
        let proof = WorkProver { options }.prove(trace).unwrap();
        let bytes = proof.to_bytes();
        let sec = proof.conjectured_security::<Blake3_256<BaseElement>>();
        let ok = winterfell::verify::<WorkAir, Blake3_256<BaseElement>, DefaultRandomCoin<Blake3_256<BaseElement>>, MerkleTree<Blake3_256<BaseElement>>>(
            proof, PublicInputs { start, result }, &winterfell::AcceptableOptions::MinConjecturedSecurity(90)).is_ok();
        let r: u128 = result.as_int();
        std::fs::write(format!("proofs/{name}.json"), format!("{{\"steps\":{n},\"security_bits\":{},\"proof_bytes\":{},\"start\":\"3\",\"result\":\"{r}\",\"proof\":\"{}\"}}", sec.bits(), bytes.len(), base64(&bytes))).unwrap();
        println!("{name}: {} bytes, {} bits, prove {:?}, native verify {ok}", bytes.len(), sec.bits(), t.elapsed());
    }
}

fn wide() {
    std::fs::create_dir_all("proofs").unwrap();
    for (name, n) in [("wide64_n16384_128bit", 1usize << 14), ("wide64_n65536_128bit", 1 << 16)] {
        let mut trace = TraceTable::new(WIDE, n);
        trace.fill(|s| for i in 0..WIDE { s[i] = BaseElement::new(3 + i as u128) }, |_, s| for i in 0..WIDE { s[i] = s[i].exp(3u32.into()) + BaseElement::new(42 + i as u128) });
        let start = trace.get(0, 0);
        let result = trace.get(0, n - 1);
        let options = ProofOptions::new(40, 8, 16, FieldExtension::None, 8, 31, BatchingMethod::Linear, BatchingMethod::Linear);
        let proof = WideProver { options }.prove(trace).unwrap();
        let bytes = proof.to_bytes();
        let sec = proof.conjectured_security::<Blake3_256<BaseElement>>();
        let r: u128 = result.as_int();
        std::fs::write(format!("proofs/{name}.json"), format!("{{\"wide\":true,\"steps\":{n},\"security_bits\":{},\"proof_bytes\":{},\"start\":\"{}\",\"result\":\"{r}\",\"proof\":\"{}\"}}", sec.bits(), bytes.len(), start.as_int(), base64(&bytes))).unwrap();
        println!("{name}: {} bytes, {} bits", bytes.len(), sec.bits());
    }
}

fn base64(b: &[u8]) -> String {
    const T: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let mut s = String::new();
    for c in b.chunks(3) {
        let n = (c[0] as u32) << 16 | (*c.get(1).unwrap_or(&0) as u32) << 8 | *c.get(2).unwrap_or(&0) as u32;
        for i in 0..4 { if i <= c.len() { s.push(T[(n >> (18 - 6 * i) & 63) as usize] as char) } else { s.push('=') } }
    }
    s
}
