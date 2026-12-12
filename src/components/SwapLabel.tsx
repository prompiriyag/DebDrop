type Props = {
  /** Every label the button can show. */
  labels: readonly string[];
  /** The label to show now; one of `labels`. */
  show: string;
};

/**
 * A button label that changes without resizing the button: every label sits in the
 * same grid cell, so the cell keeps the width of the longest one, and only `show` is visible.
 */
export default function SwapLabel({ labels, show }: Props) {
  return (
    <span className="swap">
      {labels.map((label) => (
        <span key={label} data-on={label === show}>
          {label}
        </span>
      ))}
    </span>
  );
}
