export interface SshProjectFailure {
  message: string;
  retryPassword: boolean;
}

export function SshProjectConnectError({ failure, onRetry, onCancel }: {
  failure: SshProjectFailure;
  onRetry: (password?: string) => void;
  onCancel: () => void;
}) {
  return (
    <form
      className="ssh-project-connect-error"
      onSubmit={event => {
        event.preventDefault();
        const form = event.currentTarget;
        const password = new FormData(form).get('password');
        form.reset();
        onRetry(typeof password === 'string' ? password : undefined);
      }}
    >
      <div className="conn-form-error" role="alert">{failure.message}</div>
      {failure.retryPassword && (
        <label>
          SSH password
          <input className="conn-input" name="password" type="password" required />
        </label>
      )}
      <div className="conn-actions">
        <button className="conn-btn conn-btn-cancel" type="button" onClick={onCancel}>Cancel</button>
        <button className="conn-btn conn-btn-next" type="submit">Retry connection</button>
      </div>
    </form>
  );
}
