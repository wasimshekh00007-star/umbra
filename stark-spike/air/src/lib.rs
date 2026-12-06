//! Minimal Winterfell AIR used for the on-chain STARK verification gas spike:
//! x_{i+1} = x_i^3 + 42 over n steps (the canonical Winterfell "do work" example).
#![no_std]
extern crate alloc;
use alloc::vec;
use alloc::vec::Vec;
use winter_air::{Air, AirContext, Assertion, EvaluationFrame, ProofOptions, TraceInfo, TransitionConstraintDegree};
use winter_math::{fields::f128::BaseElement, FieldElement, ToElements};

pub use winter_math::fields::f128::BaseElement as Felt;

pub struct PublicInputs {
    pub start: BaseElement,
    pub result: BaseElement,
}

impl ToElements<BaseElement> for PublicInputs {
    fn to_elements(&self) -> Vec<BaseElement> {
        vec![self.start, self.result]
    }
}

pub struct WorkAir {
    context: AirContext<BaseElement>,
    start: BaseElement,
    result: BaseElement,
}

impl Air for WorkAir {
    type BaseField = BaseElement;
    type PublicInputs = PublicInputs;

    fn new(trace_info: TraceInfo, pub_inputs: PublicInputs, options: ProofOptions) -> Self {
        assert_eq!(1, trace_info.width());
        let degrees = vec![TransitionConstraintDegree::new(3)];
        WorkAir { context: AirContext::new(trace_info, degrees, 2, options), start: pub_inputs.start, result: pub_inputs.result }
    }

    fn evaluate_transition<E: FieldElement<BaseField = Self::BaseField>>(&self, frame: &EvaluationFrame<E>, _p: &[E], result: &mut [E]) {
        let cur = frame.current()[0];
        result[0] = frame.next()[0] - (cur.exp(3u32.into()) + E::from(42u32));
    }

    fn get_assertions(&self) -> Vec<Assertion<Self::BaseField>> {
        let last = self.trace_length() - 1;
        vec![Assertion::single(0, 0, self.start), Assertion::single(0, last, self.result)]
    }

    fn context(&self) -> &AirContext<Self::BaseField> {
        &self.context
    }
}

/// Wider variant (W independent columns, degree-3 transitions) to measure how verifier gas scales with
/// trace width, which is what a real open-position AIR (Merkle path + hashes + range checks) would need.
pub const WIDE: usize = 64;
pub struct WideAir {
    context: AirContext<BaseElement>,
    start: BaseElement,
    result: BaseElement,
}
impl Air for WideAir {
    type BaseField = BaseElement;
    type PublicInputs = PublicInputs;
    fn new(trace_info: TraceInfo, pub_inputs: PublicInputs, options: ProofOptions) -> Self {
        assert_eq!(WIDE, trace_info.width());
        let degrees = (0..WIDE).map(|_| TransitionConstraintDegree::new(3)).collect();
        WideAir { context: AirContext::new(trace_info, degrees, 2, options), start: pub_inputs.start, result: pub_inputs.result }
    }
    fn evaluate_transition<E: FieldElement<BaseField = Self::BaseField>>(&self, frame: &EvaluationFrame<E>, _p: &[E], result: &mut [E]) {
        for i in 0..WIDE {
            let cur = frame.current()[i];
            result[i] = frame.next()[i] - (cur.exp(3u32.into()) + E::from((42 + i) as u32));
        }
    }
    fn get_assertions(&self) -> Vec<Assertion<Self::BaseField>> {
        let last = self.trace_length() - 1;
        vec![Assertion::single(0, 0, self.start), Assertion::single(0, last, self.result)]
    }
    fn context(&self) -> &AirContext<Self::BaseField> {
        &self.context
    }
}
