// The task returned by endpoints that start an operation (HTTP 202).
export interface SubmittedTask {
  id: string;
  action: string;
  target_type: string;
  target_id: string;
  lock_mode: string;
  remote_op_id: string;
  status: string;
  triggered_by: string;
  error_message: string;
}

export interface TaskAccepted {
  task: SubmittedTask;
}
